import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AccountStatus, EmailCodePurpose, Prisma, Role } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { UserAccountsService } from '../users/user-accounts.service';
import { CreateUserData, UsersService } from '../users/users.service';
import { AccountClosureService } from '../users/account-closure.service';
import { AuthResponseDto } from './dto/auth-response.dto';
import { CloseAccountDto, CloseAccountResponseDto } from './dto/close-account.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { RegisterResponseDto } from './dto/register-response.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { EmailCodesService } from './email-codes.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { AuthenticatedUser } from './interfaces/authenticated-user.interface';
import { JwtPayload } from './interfaces/jwt-payload.interface';
import { assertAccountUsable } from './utils/account-access.util';

const SALT_ROUNDS = 12;

/** Mensaje de conflicto por campo único del registro: mismo texto en la pre-consulta y en P2002. */
const UNIQUE_FIELD_MESSAGES = {
  email: 'Ya existe una cuenta con ese correo electrónico',
  username: 'Ese username ya está en uso',
  cedula: 'Ya existe una cuenta con esa cédula',
} as const;

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly emailCodes: EmailCodesService,
    private readonly accounts: UserAccountsService,
    private readonly closure: AccountClosureService,
  ) {}

  /**
   * Crea la cuenta y envía el código de verificación. No inicia sesión: el correo se confirma
   * primero (`verifyEmail`), decisión del dueño del producto (2026-12-04).
   */
  async register(dto: RegisterDto): Promise<RegisterResponseDto> {
    const existingEmail = await this.usersService.findByEmail(dto.email);
    if (existingEmail) {
      throw new ConflictException(UNIQUE_FIELD_MESSAGES.email);
    }
    const existingUsername = await this.usersService.findByUsername(dto.username);
    if (existingUsername) {
      throw new ConflictException(UNIQUE_FIELD_MESSAGES.username);
    }
    const existingCedula = await this.usersService.findByCedula(dto.cedula);
    if (existingCedula) {
      throw new ConflictException(UNIQUE_FIELD_MESSAGES.cedula);
    }

    const passwordHash = await bcrypt.hash(dto.password, SALT_ROUNDS);
    const user = await this.createUserOrConflict({
      email: dto.email,
      passwordHash,
      name: dto.name,
      username: dto.username,
      cedula: dto.cedula,
    });

    await this.emailCodes.issue(user, EmailCodePurpose.EMAIL_VERIFICATION);
    return { email: user.email, verificationRequired: true };
  }

  /**
   * Las tres consultas de `register` son una comodidad para dar el mensaje exacto,
   * pero entre consultar y insertar cabe otro registro: el índice único de la base
   * es la garantía real, así que su violación (P2002) devuelve el mismo 409 y no un 500.
   */
  private async createUserOrConflict(data: CreateUserData) {
    try {
      return await this.usersService.create(data);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // `meta.target` es el nombre del índice en Postgres (p. ej. `users_username_key`).
        const target = Array.isArray(error.meta?.target)
          ? error.meta.target.join(',')
          : String(error.meta?.target ?? '');
        const field = (
          Object.keys(UNIQUE_FIELD_MESSAGES) as Array<keyof typeof UNIQUE_FIELD_MESSAGES>
        ).find((key) => target.includes(key));
        throw new ConflictException(
          field ? UNIQUE_FIELD_MESSAGES[field] : 'Ya existe una cuenta con esos datos',
        );
      }
      throw error;
    }
  }

  async login(dto: LoginDto): Promise<AuthResponseDto & { refreshToken: string }> {
    let user = await this.usersService.findByEmail(dto.email);
    if (!user) {
      throw new UnauthorizedException('Credenciales inválidas');
    }

    const passwordMatches = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordMatches) {
      throw new UnauthorizedException('Credenciales inválidas');
    }
    // Cuenta cerrada por su dueño: dentro de la gracia, iniciar sesión la reactiva; vencida (el
    // job aún no la borró), ya no existe. Después de la contraseña, para no revelar el estado.
    let reactivated = false;
    if (user.status === AccountStatus.CLOSED) {
      if (!this.closure.isWithinGrace(user)) {
        throw new UnauthorizedException('Credenciales inválidas');
      }
      await this.closure.reactivate(user.id);
      user = { ...user, status: AccountStatus.ACTIVE, deletionScheduledAt: null };
      reactivated = true;
    }
    // Antes de emitir tokens: suspendida o baneada no entra.
    assertAccountUsable(user);

    // Correo sin confirmar: se reenvía un código, respetando la espera entre envíos, para que el cliente pase directo
    // a la pantalla de verificación.
    if (!user.emailVerifiedAt) {
      await this.emailCodes.issue(user, EmailCodePurpose.EMAIL_VERIFICATION);
      throw new ForbiddenException({
        message: 'Confirma tu correo para entrar. Te enviamos un código.',
        code: 'EMAIL_NOT_VERIFIED',
      });
    }

    const auth = await this.buildAuthResponse(user);
    return reactivated ? { ...auth, reactivated: true } : auth;
  }

  /**
   * Cierre definitivo de la cuenta (Configuración): exige la contraseña, oculta la cuenta de
   * inmediato, cierra todas sus sesiones y programa el borrado definitivo tras la gracia.
   */
  async closeAccount(userId: string, dto: CloseAccountDto): Promise<CloseAccountResponseDto> {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException();
    }
    if (!(await bcrypt.compare(dto.password, user.passwordHash))) {
      throw new BadRequestException('La contraseña no es correcta');
    }
    const scheduledAt = await this.closure.close(user.id);
    return { scheduledDeletionAt: scheduledAt.toISOString() };
  }

  /** Confirma el correo con el código y, como el registro no inicia sesión, la inicia aquí. */
  async verifyEmail(dto: VerifyEmailDto): Promise<AuthResponseDto & { refreshToken: string }> {
    const user = await this.usersService.findByEmail(dto.email);
    if (!user) {
      throw new BadRequestException('El código no es válido o ya venció. Pide uno nuevo.');
    }
    // Un correo ya confirmado no vuelve a pedir código ni regala una sesión: se entra por `login`.
    if (user.emailVerifiedAt) {
      throw new BadRequestException('Este correo ya está confirmado. Inicia sesión.');
    }
    await this.emailCodes.consume(user.id, EmailCodePurpose.EMAIL_VERIFICATION, dto.code);
    await this.usersService.markEmailVerified(user.id);
    // Confirmar el correo no salta una suspensión: mismo corte que `login`.
    assertAccountUsable(user);
    return this.buildAuthResponse(user);
  }

  /** Responde igual exista o no el correo, para no revelar qué cuentas hay. */
  async resendVerification(email: string): Promise<void> {
    const user = await this.usersService.findByEmail(email);
    if (user && !user.emailVerifiedAt) {
      await this.emailCodes.issue(user, EmailCodePurpose.EMAIL_VERIFICATION);
    }
  }

  /** Responde igual exista o no el correo, para no revelar qué cuentas hay. */
  async forgotPassword(email: string): Promise<void> {
    const user = await this.usersService.findByEmail(email);
    if (user) {
      await this.emailCodes.issue(user, EmailCodePurpose.PASSWORD_RESET);
    }
  }

  /**
   * Cambia la contraseña con el código de restablecimiento. Quien recibe el código demuestra que
   * el correo es suyo, así que también lo da por confirmado. No inicia sesión: el cliente vuelve
   * al login con la contraseña nueva.
   */
  async resetPassword(dto: ResetPasswordDto): Promise<void> {
    const user = await this.usersService.findByEmail(dto.email);
    if (!user) {
      throw new BadRequestException('El código no es válido o ya venció. Pide uno nuevo.');
    }
    await this.emailCodes.consume(user.id, EmailCodePurpose.PASSWORD_RESET, dto.code);
    await this.usersService.updatePasswordHash(
      user.id,
      await bcrypt.hash(dto.newPassword, SALT_ROUNDS),
    );
    if (!user.emailVerifiedAt) {
      await this.usersService.markEmailVerified(user.id);
    }
    // Quien tenía la contraseña vieja pierde todas las sesiones abiertas.
    await this.accounts.bumpTokenVersion(user.id);
  }

  /** Cambio desde ajustes: exige la contraseña actual y devuelve tokens nuevos para esta sesión. */
  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
  ): Promise<AuthResponseDto & { refreshToken: string }> {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException();
    }
    if (!(await bcrypt.compare(dto.currentPassword, user.passwordHash))) {
      throw new BadRequestException('La contraseña actual no es correcta');
    }
    await this.usersService.updatePasswordHash(
      user.id,
      await bcrypt.hash(dto.newPassword, SALT_ROUNDS),
    );
    // Cierra las demás sesiones; esta sigue con tokens emitidos con la versión nueva.
    await this.accounts.bumpTokenVersion(user.id);
    return this.buildAuthResponse({ ...user, tokenVersion: user.tokenVersion + 1 });
  }

  async refresh(user: AuthenticatedUser): Promise<AuthResponseDto & { refreshToken: string }> {
    const fullUser = await this.usersService.findById(user.id);
    if (!fullUser) {
      throw new UnauthorizedException();
    }
    assertAccountUsable(fullUser);
    return this.buildAuthResponse(fullUser);
  }

  getRefreshCookieOptions() {
    const isProduction = this.configService.get('nodeEnv') === 'production';
    return {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax' as const,
      path: '/api/auth',
      maxAge: this.parseExpiresInMs(this.configService.get<string>('jwt.refreshExpiresIn')!),
    };
  }

  private parseExpiresInMs(expiresIn: string): number {
    const match = /^(\d+)([smhd])$/.exec(expiresIn);
    if (!match) return 7 * 24 * 60 * 60 * 1000;
    const value = parseInt(match[1], 10);
    const unitMs = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2]]!;
    return value * unitMs;
  }

  private async buildAuthResponse(user: {
    id: string;
    email: string;
    name: string | null;
    role: Role;
    tokenVersion: number;
  }): Promise<AuthResponseDto & { refreshToken: string }> {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      tv: user.tokenVersion,
    };

    const accessToken = await this.jwtService.signAsync(payload, {
      secret: this.configService.get<string>('jwt.accessSecret'),
      expiresIn: this.configService.get<string>('jwt.accessExpiresIn'),
    });
    const refreshToken = await this.jwtService.signAsync(payload, {
      secret: this.configService.get<string>('jwt.refreshSecret'),
      expiresIn: this.configService.get<string>('jwt.refreshExpiresIn'),
    });

    return {
      accessToken,
      refreshToken,
      user: { id: user.id, email: user.email, name: user.name },
    };
  }
}
