import { Module } from '@nestjs/common';
import { CONFIG, type AppConfig } from '../../config/app-config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { IDENTITY_REPOSITORY } from './identity.repository';
import { JwtService } from './jwt.service';
import { PasswordService } from './password.service';
import { PostgresIdentityRepository } from './postgres-identity.repository';
import { RegistrationRateLimiter } from './registration-rate-limiter';
import { WorkspaceAccessGuard } from './workspace-access.guard';

@Module({
  controllers: [AuthController],
  providers: [
    PasswordService,
    {
      provide: JwtService,
      useFactory: (config: AppConfig) => new JwtService(config.jwt),
      inject: [CONFIG],
    },
    {
      provide: IDENTITY_REPOSITORY,
      useClass: PostgresIdentityRepository,
    },
    AuthService,
    RegistrationRateLimiter,
    WorkspaceAccessGuard,
  ],
  exports: [IDENTITY_REPOSITORY, JwtService, PasswordService, AuthService, WorkspaceAccessGuard],
})
export class IdentityModule {}
