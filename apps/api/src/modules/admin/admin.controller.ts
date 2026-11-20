import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type {
  AdminBusinessReport,
  AdminDeletedResponse,
  AdminNotificationResponse,
  AdminNotificationsResponse,
  AdminUserListResponse,
  AdminUserResponse,
} from '@luxray/shared';
import { CurrentPrincipal } from '../identity/current-principal.decorator';
import type { AuthenticatedPrincipal } from '../identity/domain';
import { AdminService } from './admin.service';
import {
  AdminReportQueryDto,
  AdminUserListQueryDto,
  CreateNotificationDto,
  SetUserDisabledDto,
  UpdateNotificationDto,
} from './dto/admin.dto';
import { PlatformAdminGuard } from './platform-admin.guard';

/**
 * Platform administration. Guarded at the class level so no handler can be
 * added without inheriting the 404-for-non-admins boundary.
 */
@Controller(['v1/admin', 'api/v1/admin'])
@UseGuards(PlatformAdminGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('users')
  public async listUsers(@Query() query: AdminUserListQueryDto): Promise<AdminUserListResponse> {
    return this.admin.listUsers({
      search: query.search,
      limit: query.limit,
      offset: query.offset,
    });
  }

  @Post('users/:userId/status')
  @HttpCode(HttpStatus.OK)
  public async setUserStatus(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('userId') userId: string,
    @Body() body: SetUserDisabledDto,
  ): Promise<AdminUserResponse> {
    return this.admin.setUserDisabled(principal.id, userId, body.disabled);
  }

  @Get('notifications')
  public async listNotifications(): Promise<AdminNotificationsResponse> {
    return this.admin.listNotifications();
  }

  @Post('notifications')
  @HttpCode(HttpStatus.CREATED)
  public async createNotification(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() body: CreateNotificationDto,
  ): Promise<AdminNotificationResponse> {
    return this.admin.createNotification(principal.id, {
      title: body.title,
      body: body.body,
      tone: body.tone,
      isActive: body.isActive,
      startsAt: body.startsAt,
      endsAt: body.endsAt,
    });
  }

  @Post('notifications/:notificationId')
  @HttpCode(HttpStatus.OK)
  public async updateNotification(
    @Param('notificationId') notificationId: string,
    @Body() body: UpdateNotificationDto,
  ): Promise<AdminNotificationResponse> {
    return this.admin.updateNotification(notificationId, {
      title: body.title,
      body: body.body,
      tone: body.tone,
      isActive: body.isActive,
      startsAt: body.startsAt,
      endsAt: body.endsAt,
    });
  }

  @Post('notifications/:notificationId/delete')
  @HttpCode(HttpStatus.OK)
  public async deleteNotification(
    @Param('notificationId') notificationId: string,
  ): Promise<AdminDeletedResponse> {
    return this.admin.deleteNotification(notificationId);
  }

  @Get('reports')
  public async report(@Query() query: AdminReportQueryDto): Promise<AdminBusinessReport> {
    return this.admin.getBusinessReport({ from: query.from, to: query.to });
  }
}
