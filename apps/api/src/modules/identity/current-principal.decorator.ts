import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { AuthenticatedPrincipal } from './domain';

/**
 * Injects the principal established by {@link WorkspaceAccessGuard}.
 * Never reads from request headers.
 */
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedPrincipal => {
    const request = context.switchToHttp().getRequest<{ principal?: AuthenticatedPrincipal }>();
    if (!request.principal) {
      throw new Error('CurrentPrincipal used on a route not protected by WorkspaceAccessGuard.');
    }
    return request.principal;
  },
);
