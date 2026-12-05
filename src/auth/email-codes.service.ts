import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailCodePurpose } from '@prisma/client';
import { createHmac, randomInt, timingSafeEqual } from 'crypto';
import { MAIL_SERVICE, MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { buildCodeEmail } from './email-templates';

/** Vigencia de un código, intentos permitidos y espera mínima entre dos envíos. */
export const EMAIL_CODE_TTL_MINUTES = 15;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;
export const EMAIL_CODE_RESEND_COOLDOWN_SECONDS = 60;

const INVALID_CODE_MESSAGE = 'El código no es válido o ya venció. Pide uno nuevo.';

/**
 * Códigos de 6 dígitos enviados por correo (verificar correo y restablecer contraseña).
 * Tabla `email_codes`, propiedad de `auth`. Solo se guarda el HMAC del código.
 */
@Injectable()
export class EmailCodesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(MAIL_SERVICE) private readonly mail: MailService,
  ) {}

  /**
   * Genera y envía un código nuevo, invalidando los anteriores del mismo propósito. Si el último
   * se envió hace menos de `EMAIL_CODE_RESEND_COOLDOWN_SECONDS`, no envía otro (devuelve `false`):
   * evita que alguien llene el buzón de otra persona.
   */
  async issue(
    user: { id: string; email: string; name: string | null },
    purpose: EmailCodePurpose,
    now = new Date(),
  ): Promise<boolean> {
    const latest = await this.prisma.emailCode.findFirst({
      where: { userId: user.id, purpose },
      orderBy: { createdAt: 'desc' },
    });
    if (
      latest &&
      now.getTime() - latest.createdAt.getTime() < EMAIL_CODE_RESEND_COOLDOWN_SECONDS * 1000
    ) {
      return false;
    }

    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    await this.prisma.$transaction([
      this.prisma.emailCode.updateMany({
        where: { userId: user.id, purpose, consumedAt: null },
        data: { consumedAt: now },
      }),
      this.prisma.emailCode.create({
        data: {
          userId: user.id,
          purpose,
          codeHash: this.hash(user.id, code),
          expiresAt: new Date(now.getTime() + EMAIL_CODE_TTL_MINUTES * 60_000),
          createdAt: now,
        },
      }),
    ]);

    await this.mail.send(buildCodeEmail(purpose, user, code, EMAIL_CODE_TTL_MINUTES));
    return true;
  }

  /**
   * Consume el código vigente si coincide. Cualquier fallo (no hay código, venció, agotó los
   * intentos o no coincide) responde el mismo 400, para no revelar cuál fue.
   */
  async consume(
    userId: string,
    purpose: EmailCodePurpose,
    code: string,
    now = new Date(),
  ): Promise<void> {
    const current = await this.prisma.emailCode.findFirst({
      where: { userId, purpose, consumedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!current || current.expiresAt <= now || current.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
      throw new BadRequestException(INVALID_CODE_MESSAGE);
    }

    if (!this.matches(current.codeHash, this.hash(userId, code))) {
      await this.prisma.emailCode.update({
        where: { id: current.id },
        data: { attempts: { increment: 1 } },
      });
      throw new BadRequestException(INVALID_CODE_MESSAGE);
    }

    await this.prisma.emailCode.update({
      where: { id: current.id },
      data: { consumedAt: now },
    });
  }

  private hash(userId: string, code: string): string {
    return createHmac('sha256', this.config.get<string>('jwt.refreshSecret')!)
      .update(`${userId}:${code}`)
      .digest('hex');
  }

  private matches(a: string, b: string): boolean {
    const left = Buffer.from(a, 'hex');
    const right = Buffer.from(b, 'hex');
    return left.length === right.length && timingSafeEqual(left, right);
  }
}
