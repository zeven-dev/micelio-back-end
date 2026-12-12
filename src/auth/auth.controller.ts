import { Body, Controller, Headers, HttpCode, Post, Res, UseGuards } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { ALL_ROLES, Roles } from '../common/decorators/roles.decorator';
import { AuthService } from './auth.service';
import { AuthResponseDto } from './dto/auth-response.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { EmailDto } from './dto/email.dto';
import { OkResponseDto } from './dto/ok-response.dto';
import { RegisterResponseDto } from './dto/register-response.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { CloseAccountDto, CloseAccountResponseDto } from './dto/close-account.dto';
import { LoginDto } from './dto/login.dto';
import { LogoutResponseDto } from './dto/logout-response.dto';
import { RegisterDto } from './dto/register.dto';
import { JwtRefreshAuthGuard } from './guards/jwt-refresh-auth.guard';
import { AuthenticatedUser } from './interfaces/authenticated-user.interface';

// Sent by the mobile app: unlike browsers, it has no persistent cookie jar,
// so it needs the refresh token back in the JSON body to store it itself.
const MOBILE_CLIENT_HEADER = 'x-client-type';
const MOBILE_CLIENT_VALUE = 'mobile';

// Endpoints que reciben o envían códigos: pocos intentos por IP y minuto, aparte del límite
// por código (5 intentos) y de la espera de 60 s entre envíos de `EmailCodesService`.
const CODE_THROTTLE = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Throttle(CODE_THROTTLE)
  @ApiCreatedResponse({ type: RegisterResponseDto })
  @Post('register')
  register(@Body() dto: RegisterDto): Promise<RegisterResponseDto> {
    return this.authService.register(dto);
  }

  /** Confirma el correo con el código e inicia sesión (misma respuesta que `login`). */
  @Public()
  @Throttle(CODE_THROTTLE)
  @HttpCode(200)
  @ApiOkResponse({ type: AuthResponseDto })
  @Post('verify-email')
  async verifyEmail(
    @Body() dto: VerifyEmailDto,
    @Res({ passthrough: true }) res: Response,
    @Headers(MOBILE_CLIENT_HEADER) clientType?: string,
  ) {
    const { refreshToken, ...result } = await this.authService.verifyEmail(dto);
    res.cookie('refresh_token', refreshToken, this.authService.getRefreshCookieOptions());
    return this.withMobileRefreshToken(result, refreshToken, clientType);
  }

  @Public()
  @Throttle(CODE_THROTTLE)
  @HttpCode(200)
  @ApiOkResponse({ type: OkResponseDto })
  @Post('verify-email/resend')
  async resendVerification(@Body() dto: EmailDto): Promise<OkResponseDto> {
    await this.authService.resendVerification(dto.email);
    return { ok: true };
  }

  @Public()
  @Throttle(CODE_THROTTLE)
  @HttpCode(200)
  @ApiOkResponse({ type: OkResponseDto })
  @Post('password/forgot')
  async forgotPassword(@Body() dto: EmailDto): Promise<OkResponseDto> {
    await this.authService.forgotPassword(dto.email);
    return { ok: true };
  }

  @Public()
  @Throttle(CODE_THROTTLE)
  @HttpCode(200)
  @ApiOkResponse({ type: OkResponseDto })
  @Post('password/reset')
  async resetPassword(@Body() dto: ResetPasswordDto): Promise<OkResponseDto> {
    await this.authService.resetPassword(dto);
    return { ok: true };
  }

  /** Cambio de contraseña desde ajustes. Devuelve tokens nuevos para la sesión actual. */
  @Roles(...ALL_ROLES)
  @Throttle(CODE_THROTTLE)
  @HttpCode(200)
  @ApiOkResponse({ type: AuthResponseDto })
  @Post('password/change')
  async changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangePasswordDto,
    @Res({ passthrough: true }) res: Response,
    @Headers(MOBILE_CLIENT_HEADER) clientType?: string,
  ) {
    const { refreshToken, ...result } = await this.authService.changePassword(user.id, dto);
    res.cookie('refresh_token', refreshToken, this.authService.getRefreshCookieOptions());
    return this.withMobileRefreshToken(result, refreshToken, clientType);
  }

  /** Cierra la cuenta (ver `AccountClosureService`). El cliente debe borrar su sesión local. */
  @Roles(...ALL_ROLES)
  @Throttle(CODE_THROTTLE)
  @HttpCode(200)
  @ApiOkResponse({ type: CloseAccountResponseDto })
  @Post('close-account')
  async closeAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CloseAccountDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CloseAccountResponseDto> {
    const result = await this.authService.closeAccount(user.id, dto);
    // Solo tras cerrar de verdad (una contraseña mala no cuesta la sesión).
    res.clearCookie('refresh_token', { path: '/api/auth' });
    return result;
  }

  @Public()
  @ApiCreatedResponse({ type: AuthResponseDto })
  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
    @Headers(MOBILE_CLIENT_HEADER) clientType?: string,
  ) {
    const { refreshToken, ...result } = await this.authService.login(dto);
    res.cookie('refresh_token', refreshToken, this.authService.getRefreshCookieOptions());
    return this.withMobileRefreshToken(result, refreshToken, clientType);
  }

  @Public()
  @UseGuards(JwtRefreshAuthGuard)
  @ApiCreatedResponse({ type: AuthResponseDto })
  @Post('refresh')
  async refresh(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
    @Headers(MOBILE_CLIENT_HEADER) clientType?: string,
  ) {
    const { refreshToken, ...result } = await this.authService.refresh(user);
    res.cookie('refresh_token', refreshToken, this.authService.getRefreshCookieOptions());
    return this.withMobileRefreshToken(result, refreshToken, clientType);
  }

  // El perfil de la sesión vive en `GET /api/users/me` (forma `Me` de
  // `API-CONTRACTS.md`); `auth` solo maneja el ciclo de vida de los tokens.
  @Roles(...ALL_ROLES)
  @ApiCreatedResponse({ type: LogoutResponseDto })
  @Post('logout')
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie('refresh_token', { path: '/api/auth' });
    return { loggedOut: true };
  }

  private withMobileRefreshToken<T extends object>(
    result: T,
    refreshToken: string,
    clientType?: string,
  ): T | (T & { refreshToken: string }) {
    if (clientType !== MOBILE_CLIENT_VALUE) {
      return result;
    }
    return { ...result, refreshToken };
  }
}
