import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { AdminController } from './admin.controller';
import { ADMIN_REPOSITORY } from './admin.repository';
import { AdminService } from './admin.service';
import { PlatformAdminGuard } from './platform-admin.guard';
import { PostgresAdminRepository } from './postgres-admin.repository';
import { PublicNotificationsController } from './public-notifications.controller';

@Module({
  imports: [IdentityModule],
  controllers: [AdminController, PublicNotificationsController],
  providers: [
    AdminService,
    PlatformAdminGuard,
    {
      provide: ADMIN_REPOSITORY,
      useClass: PostgresAdminRepository,
    },
  ],
  exports: [AdminService, ADMIN_REPOSITORY, PlatformAdminGuard],
})
export class AdminModule {}
