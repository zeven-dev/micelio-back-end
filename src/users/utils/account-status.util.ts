import { AccountStatus, AccountType } from '@prisma/client';

/**
 * Tipos de usuario que no se aplican al elegirlos: quedan como solicitud hasta que un ADMIN los
 * apruebe (decisión del dueño, 2026-12-04). El resto se aplica al instante.
 */
export const ACCOUNT_TYPES_REQUIRING_APPROVAL: readonly AccountType[] = [
  AccountType.TEACHER,
  AccountType.DIRECTIVE,
  AccountType.INSTITUTION,
];

export function requiresApproval(type: AccountType): boolean {
  return ACCOUNT_TYPES_REQUIRING_APPROVAL.includes(type);
}

export interface AccountStatusFields {
  status: AccountStatus;
  suspendedUntil: Date | null;
}

/**
 * Estado que cuenta *ahora*. Una suspensión vencida se trata como `ACTIVE` sin necesitar un job
 * que la levante: la fila puede seguir diciendo `SUSPENDED` hasta que un admin la toque, y nadie
 * queda bloqueado más allá de la fecha que se le dio.
 */
export function effectiveStatus(user: AccountStatusFields, now: Date = new Date()): AccountStatus {
  if (
    user.status === AccountStatus.SUSPENDED &&
    user.suspendedUntil !== null &&
    user.suspendedUntil.getTime() <= now.getTime()
  ) {
    return AccountStatus.ACTIVE;
  }
  return user.status;
}
