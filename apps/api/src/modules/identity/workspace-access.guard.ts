import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { WorkspaceRole } from '@luxray/shared';
import { IDENTITY_REPOSITORY, type IdentityRepository } from './identity.repository';
import { JwtService, JwtValidationError } from './jwt.service';
import { MIN_ROLE_KEY } from './min-role.decorator';
import { roleAtLeast, type AuthenticatedPrincipal } from './domain';

interface RequestWithPrincipal extends Request {
  principal?: AuthenticatedPrincipal;
  user?: AuthenticatedPrincipal;
}

/**
 * The single authorization boundary for the API.
 *
 * Identity comes exclusively from a signed bearer token. Workspace membership
 * is resolved from durable storage on every request. No request header is ever
 * trusted as an assertion of identity or role.
 */
@Injectable()
export class WorkspaceAccessGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
    @Inject(IDENTITY_REPOSITORY) private readonly identity: IdentityRepository,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithPrincipal>();
    const token = extractBearerToken(request.headers['authorization']);

    if (!token) {
      throw new UnauthorizedException('Authentication required: missing bearer token.');
    }

    let claims: { sub: string; email: string };
    try {
      const verified = this.jwt.verify(token);
      claims = { sub: verified.sub, email: verified.email };
    } catch (err) {
      const reason = err instanceof JwtValidationError ? err.reason : 'malformed';
      throw new UnauthorizedException(`Invalid access token (${reason}).`);
    }

    // Durable account state, not the token, decides whether a session still
    // works. A disabled account loses every authenticated route at once.
    const user = await this.identity.findUserById(claims.sub);
    if (user && user.disabledAt !== null) {
      throw new ForbiddenException('This account has been disabled.');
    }

    const rawWorkspaceId = request.params['workspaceId'];
    const workspaceId = Array.isArray(rawWorkspaceId) ? rawWorkspaceId[0] : rawWorkspaceId;
    if (!workspaceId) {
      // Identity-only route (e.g. token introspection).
      if (!user) {
        throw new UnauthorizedException('Invalid access token (unknown subject).');
      }
      request.principal = {
        id: user.id,
        email: user.email,
        workspaceId: '',
        role: 'viewer',
      };
      request.user = request.principal;
      return true;
    }

    const membership = await this.identity.getMembership(workspaceId, claims.sub);
    if (!membership) {
      throw new ForbiddenException('You do not have access to this workspace.');
    }

    const minimumRole =
      this.reflector.getAllAndOverride<WorkspaceRole>(MIN_ROLE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? 'viewer';

    if (!roleAtLeast(membership.role, minimumRole)) {
      throw new ForbiddenException(
        `This operation requires the '${minimumRole}' role or higher in this workspace.`,
      );
    }

    request.principal = {
      id: claims.sub,
      email: user?.email ?? claims.email,
      workspaceId,
      role: membership.role,
    };
    request.user = request.principal;

    return true;
  }
}

export function extractBearerToken(header: string | string[] | undefined): string | null {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return null;

  const match = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(value.trim());
  if (!match) return null;

  const token = match[1];
  return token && token.length <= 8192 ? token : null;
}
