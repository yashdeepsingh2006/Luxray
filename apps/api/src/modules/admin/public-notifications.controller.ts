import { Controller, Get, Header } from '@nestjs/common';
import type { PublicNotificationsResponse } from '@luxray/shared';
import { AdminService } from './admin.service';

/**
 * Public homepage banners. Deliberately unguarded: a notification is
 * site-wide content, and only active rows inside their window are returned.
 */
@Controller(['v1/notifications', 'api/v1/notifications'])
export class PublicNotificationsController {
  constructor(private readonly admin: AdminService) {}

  @Get('active')
  @Header('Cache-Control', 'no-store')
  public async active(): Promise<PublicNotificationsResponse> {
    return this.admin.listActiveNotifications();
  }
}
