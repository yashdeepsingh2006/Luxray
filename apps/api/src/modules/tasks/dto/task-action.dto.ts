import { IsIn, IsObject, IsOptional, IsString, Length } from 'class-validator';
import type { TaskProcessingStatus } from '@luxray/shared';
import {
  PROCESSING_STATUSES,
  REPORTABLE_EXPLORATION_STATUSES,
} from '../domain/task-status';

export class AssignTaskBodyDto {
  @IsString()
  @Length(1, 100)
  public agentId!: string;
}

export class RenewLeaseBodyDto {
  @IsString()
  @Length(1, 200)
  public leaseId!: string;
}

export class RecordCheckpointBodyDto {
  @IsString()
  @Length(1, 120)
  public label!: string;

  @IsObject()
  public state!: Record<string, unknown>;

  /** Required while the task is leased; fences out superseded agents. */
  @IsOptional()
  @IsString()
  @Length(1, 200)
  public leaseId?: string;
}

export class UpdateProcessingStatusBodyDto {
  @IsIn([...PROCESSING_STATUSES])
  public status!: TaskProcessingStatus;
}

export const REPORTABLE_STATUSES = [
  'RUNNING',
  'WAITING_FOR_AUTHENTICATION',
  'COMPLETED',
  'FAILED',
] as const;

export class ReportTaskStatusBodyDto {
  @IsIn([...REPORTABLE_EXPLORATION_STATUSES])
  public status!: (typeof REPORTABLE_STATUSES)[number];

  @IsOptional()
  @IsString()
  @Length(1, 2000)
  public error?: string;

  @IsOptional()
  @IsString()
  @Length(1, 200)
  public leaseId?: string;
}
