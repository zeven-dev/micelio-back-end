import { Role } from '@prisma/client';

export interface JwtPayload {
  sub: string;
  email: string;
  role: Role;
  /**
   * `User.tokenVersion` al emitir el token. Si ya no coincide (suspensión, cambio de rol o de
   * contraseña), el token deja de valer. Ausente en tokens emitidos antes de la etapa 1 del
   * admin: se lee como `0`, que es el valor inicial de todas las cuentas.
   */
  tv?: number;
}
