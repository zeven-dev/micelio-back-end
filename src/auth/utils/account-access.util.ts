import { ForbiddenException } from '@nestjs/common';
import { AccountStatus } from '@prisma/client';
import { AccountStatusFields, effectiveStatus } from '../../users/utils/account-status.util';

/** Códigos de error de cuenta (`code` del envelope de error, ver `API-CONTRACTS.md`). */
export const ACCOUNT_SUSPENDED = 'ACCOUNT_SUSPENDED';
export const ACCOUNT_BANNED = 'ACCOUNT_BANNED';
export const ACCOUNT_CLOSED = 'ACCOUNT_CLOSED';

/**
 * Corta el acceso de una cuenta suspendida (con suspensión vigente) o dada de baja. Se llama en
 * el login (después de validar la contraseña, antes de emitir tokens), en el refresh y en cada
 * petición autenticada. Responde `403` con `code` para que el cliente muestre el motivo y la
 * fecha sin parsear el texto.
 */
export function assertAccountUsable(
  user: AccountStatusFields & { statusReason: string | null; deletionScheduledAt?: Date | null },
  now: Date = new Date(),
): void {
  const status = effectiveStatus(user, now);
  if (status === AccountStatus.SUSPENDED) {
    throw new ForbiddenException({
      message: `Tu cuenta está suspendida hasta ${user.suspendedUntil!.toISOString()}`,
      code: ACCOUNT_SUSPENDED,
      details: { until: user.suspendedUntil!.toISOString(), reason: user.statusReason },
    });
  }
  if (status === AccountStatus.CLOSED) {
    // El `login` reactiva una cuenta cerrada dentro de la gracia antes de llegar aquí; en el
    // resto (refresh, peticiones con un token viejo) la cuenta simplemente está cerrada.
    throw new ForbiddenException({
      message: 'Esta cuenta fue cerrada. Inicia sesión para reactivarla mientras dure la gracia.',
      code: ACCOUNT_CLOSED,
      details: { scheduledDeletionAt: user.deletionScheduledAt?.toISOString() ?? null },
    });
  }
  if (status === AccountStatus.BANNED) {
    throw new ForbiddenException({
      message: 'Tu cuenta fue dada de baja de forma definitiva',
      code: ACCOUNT_BANNED,
      details: { reason: user.statusReason },
    });
  }
}
