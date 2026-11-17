import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import type {
  RegisterAgentResponse,
  AgentDevice,
} from '@luxray/shared';
import { AgentsService } from '../services/agents.service';
import { WorkspaceAccessGuard } from '../../identity/workspace-access.guard';
import { MinRole } from '../../identity/min-role.decorator';
import { CurrentPrincipal } from '../../identity/current-principal.decorator';
import type { AuthenticatedPrincipal } from '../../identity/domain';
import { RegisterAgentBodyDto } from '../dto/register-agent.dto';

@Controller(['v1/workspaces/:workspaceId/agents', 'api/v1/workspaces/:workspaceId/agents'])
@UseGuards(WorkspaceAccessGuard)
export class AgentsController {
  constructor(private readonly agentsService: AgentsService) {}

  /**
   * Registers a new agent device. The caller must be at least a workspace
   * `member`; identity is taken from the verified bearer token only.
   */
  @Post('register')
  @MinRole('member')
  @HttpCode(HttpStatus.CREATED)
  public async register(
    @Param('workspaceId') workspaceId: string,
    @Body() body: RegisterAgentBodyDto,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<RegisterAgentResponse> {
    return this.agentsService.registerAgent(
      {
        workspaceId,
        name: body.name,
        platform: body.platform,
        arch: body.arch,
        version: body.version,
        metadata: body.metadata,
      },
      principal.id,
    );
  }

  @Get()
  public async list(
    @Param('workspaceId') workspaceId: string,
  ): Promise<{ agents: AgentDevice[] }> {
    return { agents: await this.agentsService.listAgents(workspaceId) };
  }

  @Get(':agentId')
  public async getOne(
    @Param('workspaceId') workspaceId: string,
    @Param('agentId') agentId: string,
  ): Promise<{ agent: AgentDevice }> {
    return { agent: await this.agentsService.getAgent(workspaceId, agentId) };
  }

  @Post(':agentId/rotate-credentials')
  @MinRole('admin')
  @HttpCode(HttpStatus.OK)
  public async rotateCredentials(
    @Param('workspaceId') workspaceId: string,
    @Param('agentId') agentId: string,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<RegisterAgentResponse> {
    return this.agentsService.rotateCredentials(workspaceId, agentId, principal.id);
  }

  @Delete(':agentId')
  @MinRole('admin')
  public async revoke(
    @Param('workspaceId') workspaceId: string,
    @Param('agentId') agentId: string,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<{ agent: AgentDevice }> {
    return { agent: await this.agentsService.revokeAgent(workspaceId, agentId, principal.id) };
  }
}
