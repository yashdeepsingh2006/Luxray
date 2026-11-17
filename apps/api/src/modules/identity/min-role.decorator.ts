import { SetMetadata } from '@nestjs/common';
import type { WorkspaceRole } from '@luxray/shared';

export const MIN_ROLE_KEY = 'luxray:min-workspace-role';

/**
 * Minimum workspace role required to reach a handler.
 * Defaults to `viewer` (i.e. any member) when absent.
 */
export const MinRole = (role: WorkspaceRole): MethodDecorator & ClassDecorator =>
  SetMetadata(MIN_ROLE_KEY, role);
