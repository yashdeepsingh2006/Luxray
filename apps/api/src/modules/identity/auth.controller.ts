import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import type { LoginResponse } from '@luxray/shared';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';

@Controller(['v1/auth', 'api/v1/auth'])
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  public async login(@Body() body: LoginDto): Promise<LoginResponse> {
    return this.authService.login({ email: body.email, password: body.password });
  }
}
