import { IsEmail, IsOptional, IsString, Length, MaxLength } from 'class-validator';

export class RegisterDto {
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(320)
  public email!: string;

  @IsString()
  @Length(8, 200)
  public password!: string;

  /** Shown in the dashboard; a default is derived from the email when absent. */
  @IsOptional()
  @IsString()
  @Length(1, 80)
  public workspaceName?: string;
}
