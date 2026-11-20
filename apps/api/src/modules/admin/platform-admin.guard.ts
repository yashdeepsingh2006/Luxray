import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Request } from 'express';
import { CONFIG, isAdminEmail, type AppConfig } from '../../config/app-config';
import { extractBearerToken } from '../identity/workspace-access.guard';
import { IDENTITY_REPOSITORY, type IdentityRepository } from '../identity/identity.repository';
import { JwtService } from '../identity/jwt.service';
import type { AuthenticatedPrincipal } from '../identity/domain';

interface RequestWithPrincipal extends Request {
  principal?: AuthenticatedPrincipal;
  user?: AuthenticatedPrincipal;
}

/**
 * Authorization boundary for platform administration.
 *
 * Every failure — missing token, invalid token, unknown or disabled account,
 * account not listed in `ADMIN_EMAILS` — answers 404. A caller who is not an
 * administrator cannot distinguish "this route exists but you may not use it"
 * from "this route does not exist", which is exactly the surface we want.
 */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    @Inject(IDENTITY_REPOSITORY) private readonly identity: IdentityRepository,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithPrincipal>();
    const token = extractBearerToken(request.headers['authorization']);
    if (!token) throw new NotFoundException();

    let subjectId: string;
    try {
      subjectId = this.jwt.verify(token).sub;
    } catch {
      throw new NotFoundException();
    }

    const user = await this.identity.findUserById(subjectId);
    if (!user || user.disabledAt !== null || !isAdminEmail(this.config, user.email)) {
      throw new NotFoundException();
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
}
