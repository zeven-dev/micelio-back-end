import { UnauthorizedException } from '@nestjs/common';
import { UserAccountsService } from '../../users/user-accounts.service';
import { AuthenticatedUser } from '../interfaces/authenticated-user.interface';
import { JwtPayload } from '../interfaces/jwt-payload.interface';
import { assertAccountUsable } from '../utils/account-access.util';

/**
 * Validación común de access y refresh: el token firmado no basta. Se lee el estado actual de la
 * cuenta (una consulta por clave primaria) para que una suspensión, un cambio de rol o de
 * contraseña surtan efecto al instante y no cuando expire el token. El rol sale de la base, no
 * del token.
 */
export async function validateSession(
  payload: JwtPayload,
  accounts: UserAccountsService,
): Promise<AuthenticatedUser> {
  if (!payload?.sub) {
    throw new UnauthorizedException();
  }
  const state = await accounts.getAuthState(payload.sub);
  if (!state || state.tokenVersion !== (payload.tv ?? 0)) {
    throw new UnauthorizedException('La sesión ya no es válida; inicia sesión de nuevo');
  }
  assertAccountUsable(state);
  void accounts.touchLastSeen(state);
  return { id: state.id, email: state.email, role: state.role };
}
