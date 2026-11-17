import { IsEmail, IsString, Length, MaxLength } from 'class-validator';

export class LoginDto {
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(320)
  public email!: string;

  @IsString()
  @Length(8, 200)
  public password!: string;
}
