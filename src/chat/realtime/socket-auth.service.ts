import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { validateSession } from '../../auth/strategies/validate-session';
import { assertAccountUsable } from '../../auth/utils/account-access.util';
import { UserAccountsService } from '../../users/user-accounts.service';

/** Quién es el dueño de un socket, fijado al conectar. */
export interface SocketUser {
  id: string;
  role: Role;
  /** `User.tokenVersion` del token con el que se conectó. */
  tv: number;
  /** Vencimiento del access token (segundos desde epoch). */
  exp: number;
}

/**
 * Autenticación del socket **idéntica a la de REST**: mismo JWT de acceso, misma
 * `validateSession` (tokenVersion + cuenta activa; suspendidas y baneadas fuera). Además, como un
 * socket vive mucho más que una petición, `revalidate` repite la comprobación mientras dura.
 */
@Injectable()
export class SocketAuthService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly accounts: UserAccountsService,
  ) {}

  /** Lanza ante cualquier fallo; quien llama no revela el motivo al cliente. */
  async authenticate(token: unknown): Promise<SocketUser> {
    if (typeof token !== 'string' || token.length === 0 || token.length > 4096) {
      throw new Error('missing token');
    }
    const payload = await this.jwt.verifyAsync<JwtPayload & { exp: number }>(token, {
      secret: this.config.get<string>('jwt.accessSecret')!,
    });
    const user = await validateSession(payload, this.accounts);
    return { id: user.id, role: user.role, tv: payload.tv ?? 0, exp: payload.exp };
  }

  /** `false` si el token venció, cambió `tokenVersion` o la cuenta ya no puede operar. */
  async revalidate(user: SocketUser, now: number = Date.now()): Promise<boolean> {
    if (now / 1000 >= user.exp) return false;
    const state = await this.accounts.getAuthState(user.id);
    if (!state || state.tokenVersion !== user.tv) return false;
    try {
      assertAccountUsable(state);
    } catch {
      return false;
    }
    return true;
  }
}
