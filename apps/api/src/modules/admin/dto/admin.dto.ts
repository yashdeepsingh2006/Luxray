import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
} from 'class-validator';
import { PLATFORM_NOTIFICATION_TONES } from '@luxray/shared';

const TONES = [...PLATFORM_NOTIFICATION_TONES];

export class AdminUserListQueryDto {
  /** Literal case-insensitive substring of the email address. */
  @IsOptional()
  @IsString()
  @Length(1, 200)
  public search?: string;

  /** Page size; numeric string because query parameters are not transformed. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,3}$/)
  public limit?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{1,7}$/)
  public offset?: string;
}

export class SetUserDisabledDto {
  @IsBoolean()
  public disabled!: boolean;
}

export class CreateNotificationDto {
  @IsString()
  @Length(1, 120)
  public title!: string;

  @IsString()
  @Length(1, 2000)
  public body!: string;

  @IsString()
  @IsIn(TONES)
  public tone!: string;

  @IsOptional()
  @IsBoolean()
  public isActive?: boolean;

  /** Epoch milliseconds; null removes the lower bound. */
  @IsOptional()
  @IsInt()
  @Min(0)
  public startsAt?: number | null;

  /** Epoch milliseconds; null removes the upper bound. */
  @IsOptional()
  @IsInt()
  @Min(0)
  public endsAt?: number | null;
}

export class UpdateNotificationDto {
  @IsOptional()
  @IsString()
  @Length(1, 120)
  public title?: string;

  @IsOptional()
  @IsString()
  @Length(1, 2000)
  public body?: string;

  @IsOptional()
  @IsString()
  @IsIn(TONES)
  public tone?: string;

  @IsOptional()
  @IsBoolean()
  public isActive?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  public startsAt?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  public endsAt?: number | null;
}

export class AdminReportQueryDto {
  /** Epoch milliseconds. Omitted defaults to the last 30 days. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,16}$/)
  public from?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{1,16}$/)
  public to?: string;
}
