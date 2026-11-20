import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Ip,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { AuthMeResponse, LoginResponse, RegisterResponse } from '@luxray/shared';
import { CurrentPrincipal } from './current-principal.decorator';
import type { AuthenticatedPrincipal } from './domain';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { RegistrationRateLimiter } from './registration-rate-limiter';
import { WorkspaceAccessGuard } from './workspace-access.guard';

@Controller(['v1/auth', 'api/v1/auth'])
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly registrationLimiter: RegistrationRateLimiter,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  public async login(@Body() body: LoginDto): Promise<LoginResponse> {
    return this.authService.login({ email: body.email, password: body.password });
  }

  /**
   * Identity of the caller. The token is verified and the account is loaded
   * from storage on every call, so a disabled account cannot keep a session
   * alive and an admin change to `ADMIN_EMAILS` is visible immediately.
   */
  @Get('me')
  @UseGuards(WorkspaceAccessGuard)
  public me(@CurrentPrincipal() principal: AuthenticatedPrincipal): AuthMeResponse {
    return this.authService.currentUser(principal);
  }

  /**
   * Self-service account creation. Requires the same credentials as an account
   * created by seeding, and signs the caller in on success.
   */
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  public async register(@Body() body: RegisterDto, @Ip() clientIp: string): Promise<RegisterResponse> {
    const key = clientIp || 'unknown';
    if (!this.registrationLimiter.consume(key)) {
      const retryAfterSeconds = Math.ceil(this.registrationLimiter.retryAfterMs(key) / 1000);
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: 'Too many accounts created from this address. Try again later.',
          retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return this.authService.register({
      email: body.email,
      password: body.password,
      workspaceName: body.workspaceName,
    });
  }
}
