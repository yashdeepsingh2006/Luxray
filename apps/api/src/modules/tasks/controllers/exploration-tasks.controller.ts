import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import type {
  ExplorationJobType,
  ExplorationOpenApiFormat,
  ExplorationTask,
  ExplorationTaskCheckpoint,
  ExplorationTaskEvent,
  ExplorationTaskOpenApi,
  ExplorationTaskPage,
  ExplorationTaskReport,
  ListExplorationTasksResponse,
} from '@luxray/shared';
import { CurrentPrincipal } from '../../identity/current-principal.decorator';
import type { AuthenticatedPrincipal } from '../../identity/domain';
import { MinRole } from '../../identity/min-role.decorator';
import { WorkspaceAccessGuard } from '../../identity/workspace-access.guard';
import { CreateTaskBodyDto, ListTasksQueryDto } from '../dto/create-task.dto';
import {
  AssignTaskBodyDto,
  RecordCheckpointBodyDto,
  RenewLeaseBodyDto,
  ReportTaskStatusBodyDto,
  UpdateProcessingStatusBodyDto,
} from '../dto/task-action.dto';
import { ExplorationTasksService } from '../services/exploration-tasks.service';

@Controller(['v1/workspaces/:workspaceId/tasks', 'api/v1/workspaces/:workspaceId/tasks'])
@UseGuards(WorkspaceAccessGuard)
export class ExplorationTasksController {
  constructor(private readonly tasks: ExplorationTasksService) {}

  /**
   * Creates a queued exploration task. An optional `Idempotency-Key` header
   * makes retries safe: replaying the same key with the same definition
   * returns the original task instead of creating a duplicate.
   */
  @Post()
  @MinRole('member')
  @HttpCode(HttpStatus.CREATED)
  public async create(
    @Param('workspaceId') workspaceId: string,
    @Body() body: CreateTaskBodyDto,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<{ task: ExplorationTask }> {
    const task = await this.tasks.createTask(workspaceId, principal.id, {
      startUrl: body.startUrl,
      jobType: body.jobType as ExplorationJobType | undefined,
      name: body.name,
      scope: body.scope,
      maxAttempts: body.maxAttempts,
      idempotencyKey,
    });
    return { task };
  }

  @Get()
  public async list(
    @Param('workspaceId') workspaceId: string,
    @Query() query: ListTasksQueryDto,
  ): Promise<ListExplorationTasksResponse> {
    return this.tasks.listTasks(workspaceId, {
      status: query.status,
      agentId: query.agentId,
      limit: query.limit === undefined ? undefined : Number(query.limit),
      cursor: query.cursor,
    });
  }

  @Get(':taskId')
  public async getOne(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
  ): Promise<{ task: ExplorationTask; events: readonly ExplorationTaskEvent[] }> {
    return this.tasks.getTaskDetail(workspaceId, taskId);
  }

  @Get(':taskId/events')
  public async events(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
  ): Promise<{ events: readonly ExplorationTaskEvent[] }> {
    return { events: await this.tasks.listTaskEvents(workspaceId, taskId) };
  }

  @Get(':taskId/checkpoints')
  public async checkpoints(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
  ): Promise<{ checkpoints: readonly ExplorationTaskCheckpoint[] }> {
    return { checkpoints: await this.tasks.listTaskCheckpoints(workspaceId, taskId) };
  }

  /**
   * Pages observed by the crawl, in visit order.
   *
   * The agent streams each page to Kafka as it happens; this endpoint reads the
   * copy the control plane stored, so a dashboard shows progress without
   * holding a stream consumer of its own.
   */
  @Get(':taskId/pages')
  public async pages(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
  ): Promise<{ pages: readonly ExplorationTaskPage[] }> {
    return { pages: await this.tasks.listTaskPages(workspaceId, taskId) };
  }

  /**
   * The structured outcome stored with the completion, or null when the task
   * never completed. The report is metadata; the pages it counts are read from
   * the pages endpoint above.
   */
  @Get(':taskId/report')
  public async report(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
  ): Promise<{ report: ExplorationTaskReport | null }> {
    return { report: await this.tasks.getTaskReport(workspaceId, taskId) };
  }

  /**
   * Whether the completed crawl produced an OpenAPI specification, and what it
   * contains. Documents are read from the format-specific route below so this
   * response stays small.
   */
  @Get(':taskId/openapi')
  public async openApi(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
  ): Promise<{ spec: ExplorationTaskOpenApi | null }> {
    return { spec: await this.tasks.getTaskOpenApi(workspaceId, taskId) };
  }

  /**
   * Downloads one serialization of the stored specification.
   *
   * The bytes are returned exactly as the agent generated them; the control
   * plane never re-serializes, so a digest taken locally still matches. A
   * document omitted for exceeding the transport budget answers 409 rather than
   * a partial file.
   */
  @Get(':taskId/openapi/:format')
  public async openApiDocument(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
    @Param('format') format: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    if (format !== 'json' && format !== 'yaml') {
      throw new BadRequestException("format must be 'json' or 'yaml'.");
    }

    const document = await this.tasks.getTaskOpenApiDocument(
      workspaceId,
      taskId,
      format as ExplorationOpenApiFormat,
    );
    response.setHeader('Content-Type', `${document.contentType}; charset=utf-8`);
    response.setHeader('Content-Disposition', `attachment; filename="openapi.${format}"`);
    response.setHeader('Content-Length', Buffer.byteLength(document.content, 'utf8'));
    return document.content;
  }

  @Post(':taskId/cancel')
  @MinRole('member')
  @HttpCode(HttpStatus.OK)
  public async cancel(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<{ task: ExplorationTask }> {
    return { task: await this.tasks.cancelTask(workspaceId, principal.id, taskId) };
  }

  @Post(':taskId/pause')
  @MinRole('member')
  @HttpCode(HttpStatus.OK)
  public async pause(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<{ task: ExplorationTask }> {
    return { task: await this.tasks.pauseTask(workspaceId, principal.id, taskId) };
  }

  @Post(':taskId/resume')
  @MinRole('member')
  @HttpCode(HttpStatus.OK)
  public async resume(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<{ task: ExplorationTask }> {
    return { task: await this.tasks.resumeTask(workspaceId, principal.id, taskId) };
  }

  @Post(':taskId/retry')
  @MinRole('member')
  @HttpCode(HttpStatus.OK)
  public async retry(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<{ task: ExplorationTask }> {
    return { task: await this.tasks.retryTask(workspaceId, principal.id, taskId) };
  }

  @Post(':taskId/assign')
  @MinRole('member')
  @HttpCode(HttpStatus.OK)
  public async assign(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
    @Body() body: AssignTaskBodyDto,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<{ task: ExplorationTask }> {
    return {
      task: await this.tasks.assignTask(workspaceId, principal.id, taskId, body.agentId),
    };
  }

  @Post(':taskId/lease/renew')
  @MinRole('member')
  @HttpCode(HttpStatus.OK)
  public async renewLease(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
    @Body() body: RenewLeaseBodyDto,
  ): Promise<{ task: ExplorationTask }> {
    return { task: await this.tasks.renewTaskLease(workspaceId, taskId, body.leaseId) };
  }

  /** Progress and terminal status reported by the leased execution agent. */
  @Post(':taskId/status')
  @MinRole('member')
  @HttpCode(HttpStatus.OK)
  public async reportStatus(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
    @Body() body: ReportTaskStatusBodyDto,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<{ task: ExplorationTask }> {
    return {
      task: await this.tasks.reportStatus(workspaceId, principal.id, taskId, {
        status: body.status,
        error: body.error,
        leaseId: body.leaseId,
      }),
    };
  }

  /**
   * Checkpoints will be written by the execution agent in Milestone 3. Until
   * agent-authenticated routes exist, only a workspace admin may append one.
   */
  @Post(':taskId/checkpoints')
  @MinRole('admin')
  @HttpCode(HttpStatus.CREATED)
  public async recordCheckpoint(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
    @Body() body: RecordCheckpointBodyDto,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<{ checkpoint: ExplorationTaskCheckpoint }> {
    return {
      checkpoint: await this.tasks.recordCheckpoint(workspaceId, principal.id, taskId, {
        label: body.label,
        state: body.state,
        leaseId: body.leaseId,
      }),
    };
  }

  /**
   * Moves the intelligence pipeline without touching exploration state, so a
   * failed OpenAPI generation can be retried without re-crawling the site.
   */
  @Post(':taskId/processing-status')
  @MinRole('admin')
  @HttpCode(HttpStatus.OK)
  public async updateProcessingStatus(
    @Param('workspaceId') workspaceId: string,
    @Param('taskId') taskId: string,
    @Body() body: UpdateProcessingStatusBodyDto,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<{ task: ExplorationTask }> {
    return {
      task: await this.tasks.updateProcessingStatus(
        workspaceId,
        principal.id,
        taskId,
        body.status,
      ),
    };
  }
}
