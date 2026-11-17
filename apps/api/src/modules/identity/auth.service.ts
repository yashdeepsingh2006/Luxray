import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { LoginRequest, LoginResponse } from '@luxray/shared';
import { CONFIG, type AppConfig } from '../../config/app-config';
import { IDENTITY_REPOSITORY, type IdentityRepository } from './identity.repository';
import { JwtService } from './jwt.service';
import { PasswordService } from './password.service';

@Injectable()
export class AuthService {
  constructor(
    @Inject(IDENTITY_REPOSITORY)
    private readonly identity: IdentityRepository,
    private readonly jwt: JwtService,
    private readonly passwords: PasswordService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Verifies credentials and issues a workspace-agnostic access token.
   * Workspace membership is resolved per request by the guard, so a stolen
   * token cannot be replayed against a workspace the user does not belong to.
   */
  public async login(request: LoginRequest): Promise<LoginResponse> {
    const email = request.email.trim().toLowerCase();
    const user = await this.identity.findUserByEmail(email);

    if (!user) {
      // Burn comparable CPU so response timing cannot enumerate accounts.
      await this.passwords.dummyVerify(request.password);
      throw new UnauthorizedException('Invalid email or password.');
    }

    const valid = await this.passwords.verify(request.password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    const memberships = await this.identity.listMembershipsForUser(user.id);

    const workspaces = await Promise.all(
      memberships.map(async (membership) => {
        const workspace = await this.identity.findWorkspaceById(membership.workspaceId);
        return {
          id: membership.workspaceId,
          name: workspace?.name ?? membership.workspaceId,
          role: membership.role,
        };
      }),
    );

    const accessToken = this.jwt.sign({ id: user.id, email: user.email });

    return {
      accessToken,
      expiresAt: Date.now() + this.config.jwt.ttlSeconds * 1000,
      user: { id: user.id, email: user.email },
      workspaces,
    };
  }
}
