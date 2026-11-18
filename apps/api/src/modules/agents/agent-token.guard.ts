import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AgentEntity } from './domain/agent.entity';
import { AgentsService } from './services/agents.service';

export interface RequestWithAgent extends Request {
  agent?: AgentEntity;
}

/**
 * Authenticates a request with an agent token instead of a user session.
 *
 * This boundary exists for callers that are not users: a local agent asking the
 * control plane to run a URL it was given on that machine. The token is the same
 * one the agent uses on its WebSocket, and the resolved agent is the only
 * identity the request may act as.
 */
@Injectable()
export class AgentTokenGuard implements CanActivate {
  constructor(private readonly agents: AgentsService) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithAgent>();
    const token = extractBearerToken(request.headers['authorization']);

    if (!token) {
      throw new UnauthorizedException('Authentication required: missing agent token.');
    }

    try {
      request.agent = await this.agents.authenticateToken(token);
    } catch (error) {
      // Storage and validation failures are all authentication failures here;
      // the reason is deliberately not echoed back to the caller.
      void error;
      throw new UnauthorizedException('Invalid agent credentials.');
    }

    return true;
  }
}

function extractBearerToken(header: string | string[] | undefined): string | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match?.[1]?.trim() ?? null;
}
