import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Max,
  Min,
} from 'class-validator';

export class CreateTaskBodyDto {
  /**
   * Absolute HTTP(S) URL the exploration starts from. Optional for `TEST`
   * jobs, which never visit the network. The service re-validates it because
   * these DTOs are only the first line of defence.
   */
  @IsOptional()
  @IsString()
  @Length(1, 2048)
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true, require_tld: false },
    { message: 'startUrl must be an absolute http(s) URL' },
  )
  public startUrl?: string;

  /** M3 can only execute TEST; EXPLORATION is reserved for M4. */
  @IsOptional()
  @IsString()
  @IsIn(['TEST', 'EXPLORATION'])
  public jobType?: string;

  @IsOptional()
  @IsString()
  @Length(1, 120)
  public name?: string;

  @IsOptional()
  @IsObject()
  public scope?: Record<string, unknown>;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  public maxAttempts?: number;
}

export class ListTasksQueryDto {
  @IsOptional()
  @IsString()
  public status?: string;

  @IsOptional()
  @IsString()
  @Length(1, 100)
  public agentId?: string;

  /** Numeric string because query parameters are never transformed here. */
  @IsOptional()
  @IsString()
  public limit?: string;

  @IsOptional()
  @IsString()
  @Length(1, 256)
  public cursor?: string;
}
