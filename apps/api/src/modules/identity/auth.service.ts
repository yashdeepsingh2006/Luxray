import * as crypto from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type {
  AuthMeResponse,
  AuthUser,
  AuthWorkspaceSummary,
  LoginRequest,
  LoginResponse,
  RegisterRequest,
  RegisterResponse,
} from '@luxray/shared';
import { CONFIG, isAdminEmail, type AppConfig } from '../../config/app-config';
import { EmailAlreadyRegisteredError, type UserRecord } from './domain';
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

    if (user.disabledAt !== null) {
      throw new ForbiddenException(
        'This account has been disabled. Contact a platform administrator.',
      );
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

    return this.issueSession(user, workspaces);
  }

  /**
   * Self-service signup: creates the account and its first workspace (as owner)
   * and signs the caller in immediately.
   *
   * Registration is closed in production unless ALLOW_REGISTRATION explicitly
   * enables it, and the controller applies a per-IP hourly cap. Without those
   * two controls an unauthenticated endpoint would let anyone mint accounts.
   */
  public async register(request: RegisterRequest): Promise<RegisterResponse> {
    if (!this.config.allowRegistration) {
      throw new ForbiddenException(
        'Account registration is disabled on this deployment. Ask an administrator for an account.',
      );
    }

    const email = request.email.trim().toLowerCase();
    const workspaceName = request.workspaceName?.trim() || defaultWorkspaceName(email);

    if (await this.identity.findUserByEmail(email)) {
      throw new ConflictException('An account with this email already exists.');
    }

    const createdAt = Date.now();
    const userId = `usr_${crypto.randomUUID()}`;
    const workspaceId = `ws_${crypto.randomUUID()}`;

    const user: UserRecord = {
      id: userId,
      email,
      passwordHash: await this.passwords.hash(request.password),
      createdAt,
      disabledAt: null,
    };
    const workspace = { id: workspaceId, name: workspaceName, createdAt };
    const membership = { workspaceId, userId, role: 'owner' as const, createdAt };

    try {
      await this.identity.createAccount({ user, workspace, membership });
    } catch (error) {
      // Two simultaneous requests can both pass the pre-check above; the unique
      // index is the authority, and it surfaces here.
      if (error instanceof EmailAlreadyRegisteredError) {
        throw new ConflictException('An account with this email already exists.');
      }
      throw error;
    }

    return this.issueSession(user, [
      { id: workspace.id, name: workspace.name, role: 'owner' },
    ]);
  }

  /** True when the address is a configured platform administrator. */
  public isAdmin(email: string): boolean {
    return isAdminEmail(this.config, email);
  }

  /**
   * Identity-only read for a token holder. Lets a dashboard refresh the
   * `isAdmin` flag after `ADMIN_EMAILS` changes, without a new password login.
   */
  public currentUser(user: Pick<UserRecord, 'id' | 'email'>): AuthMeResponse {
    return { user: this.toAuthUser(user) };
  }

  private toAuthUser(user: Pick<UserRecord, 'id' | 'email'>): AuthUser {
    return {
      id: user.id,
      email: user.email,
      isAdmin: isAdminEmail(this.config, user.email),
    };
  }

  private issueSession(
    user: Pick<UserRecord, 'id' | 'email'>,
    workspaces: readonly AuthWorkspaceSummary[],
  ): LoginResponse {
    return {
      accessToken: this.jwt.sign({ id: user.id, email: user.email }),
      expiresAt: Date.now() + this.config.jwt.ttlSeconds * 1000,
      user: this.toAuthUser(user),
      workspaces,
    };
  }
}

/** "ada.lovelace@example.com" becomes "Ada.lovelace's workspace". */
function defaultWorkspaceName(email: string): string {
  const localPart = (email.split('@')[0] ?? 'personal').slice(0, 40) || 'personal';
  return `${localPart.charAt(0).toUpperCase()}${localPart.slice(1)}'s workspace`;
}
