import {
  Controller,
  Post,
  Get,
  Delete,
  Param,
  Body,
  Req,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type {
  RegisterAgentRequest,
  RegisterAgentResponse,
  AgentDevice,
} from '@luxray/shared';
import { AgentsService } from '../services/agents.service';
import { TenantAuthGuard } from '../guards/tenant-auth.guard';

@Controller(['v1/workspaces/:workspaceId/agents', 'api/v1/workspaces/:workspaceId/agents'])
@UseGuards(TenantAuthGuard)
export class AgentsController {
  constructor(private readonly agentsService: AgentsService) {}

  /**
   * Registers a new agent device under the specified workspace.
   * Returns the agent device entity and the one-time plaintext secret token.
   */
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  public async register(
    @Param('workspaceId') workspaceId: string,
    @Body() body: Omit<RegisterAgentRequest, 'workspaceId'>,
    @Req() req: Request,
  ): Promise<RegisterAgentResponse> {
    const userId = (req as any).user?.id || (req.headers['x-user-id'] as string) || 'user_default';
    const dto: RegisterAgentRequest = {
      ...body,
      workspaceId,
    };
    return this.agentsService.registerAgent(dto, userId);
  }

  /**
   * Lists all registered agents for the given workspace.
   * Guaranteed tenant-isolated.
   */
  @Get()
  public async list(
    @Param('workspaceId') workspaceId: string,
  ): Promise<{ agents: AgentDevice[] }> {
    const agents = await this.agentsService.listAgents(workspaceId);
    return { agents };
  }

  /**
   * Retrieves single agent details within the workspace boundary.
   */
  @Get(':agentId')
  public async getOne(
    @Param('workspaceId') workspaceId: string,
    @Param('agentId') agentId: string,
  ): Promise<{ agent: AgentDevice }> {
    const agent = await this.agentsService.getAgent(workspaceId, agentId);
    return { agent };
  }

  /**
   * Rotates credentials for an existing agent device.
   * Returns newly generated secret token once. Requires admin role.
   */
  @Post(':agentId/rotate-credentials')
  @HttpCode(HttpStatus.OK)
  public async rotateCredentials(
    @Param('workspaceId') workspaceId: string,
    @Param('agentId') agentId: string,
    @Req() req: Request,
  ): Promise<RegisterAgentResponse> {
    const userId = (req as any).user?.id || (req.headers['x-user-id'] as string) || 'user_default';
    return this.agentsService.rotateCredentials(workspaceId, agentId, userId);
  }

  /**
   * Permanently revokes an agent.
   * Immediately terminates active WebSocket sessions and blocks future connections.
   */
  @Delete(':agentId')
  public async revoke(
    @Param('workspaceId') workspaceId: string,
    @Param('agentId') agentId: string,
    @Req() req: Request,
  ): Promise<{ agent: AgentDevice }> {
    const userId = (req as any).user?.id || (req.headers['x-user-id'] as string) || 'user_default';
    const agent = await this.agentsService.revokeAgent(workspaceId, agentId, userId);
    return { agent };
  }
}
