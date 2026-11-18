import { createParamDecorator, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { AgentEntity } from './domain/agent.entity';
import type { RequestWithAgent } from './agent-token.guard';

/**
 * The agent authenticated by `AgentTokenGuard`. A route that uses this
 * decorator without the guard fails loudly instead of silently acting as an
 * anonymous caller.
 */
export const CurrentAgent = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AgentEntity => {
    const request = context.switchToHttp().getRequest<RequestWithAgent>();
    if (!request.agent) {
      throw new UnauthorizedException('Agent authentication required.');
    }
    return request.agent;
  },
);
