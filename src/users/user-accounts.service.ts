import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AccountStatus,
  AccountType,
  Prisma,
  Role,
  Verification,
  VerificationSource,
} from '@prisma/client';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.util';
import { CursorPage, DEFAULT_PAGE_LIMIT } from '../common/dto/cursor-pagination.dto';
import { PrismaService } from '../prisma/prisma.service';
import { STORAGE_SERVICE, StorageService } from '../storage/storage.service';
import { effectiveStatus, requiresApproval } from './utils/account-status.util';

/** Lo mínimo que la autenticación necesita leer en cada petición. */
export interface AuthState {
  id: string;
  email: string;
  role: Role;
  status: AccountStatus;
  suspendedUntil: Date | null;
  statusReason: string | null;
  tokenVersion: number;
  lastSeenAt: Date | null;
  deletionScheduledAt: Date | null;
}

/** Fila de usuario para el panel de administración (incluye datos que nunca salen en `UserPublic`). */
export interface AdminUserRow {
  id: string;
  username: string;
  name: string;
  email: string;
  cedula: string;
  avatarUrl: string | null;
  role: Role;
  accountType: AccountType | null;
  requestedAccountType: AccountType | null;
  accountTypeRequestedAt: Date | null;
  status: AccountStatus;
  suspendedUntil: Date | null;
  statusReason: string | null;
  isVerified: boolean;
  createdAt: Date;
  lastSeenAt: Date | null;
}

export interface AdminUserSearch {
  q?: string;
  role?: Role;
  status?: AccountStatus;
  accountType?: AccountType;
  cursor?: string;
  limit?: number;
}

/** `lastSeenAt` se escribe como mucho una vez cada 5 minutos por usuario. */
const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;

const AUTH_STATE_SELECT = {
  id: true,
  email: true,
  role: true,
  status: true,
  suspendedUntil: true,
  statusReason: true,
  tokenVersion: true,
  lastSeenAt: true,
  deletionScheduledAt: true,
} satisfies Prisma.UserSelect;

const ADMIN_ROW_SELECT = {
  id: true,
  username: true,
  name: true,
  email: true,
  cedula: true,
  avatarKey: true,
  role: true,
  accountType: true,
  requestedAccountType: true,
  accountTypeRequestedAt: true,
  status: true,
  suspendedUntil: true,
  statusReason: true,
  createdAt: true,
  lastSeenAt: true,
} satisfies Prisma.UserSelect;

type AdminRowRecord = Prisma.UserGetPayload<{ select: typeof ADMIN_ROW_SELECT }>;

interface CreatedCursor {
  c: string;
  id: string;
}

function isCreatedCursor(value: unknown): value is CreatedCursor {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as CreatedCursor).c === 'string' &&
    typeof (value as CreatedCursor).id === 'string' &&
    !Number.isNaN(Date.parse((value as CreatedCursor).c))
  );
}

/**
 * Cuenta del usuario como *cuenta*: tipo de usuario, estado (suspensión), versión de tokens y
 * verificado. Vive en `users` porque son columnas y tablas de este dominio; `admin` y `auth` la
 * usan por servicio (regla 7). La auditoría de quién hizo qué **no** vive aquí: es de `admin`.
 */
@Injectable()
export class UserAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_SERVICE) private readonly storageService: StorageService,
  ) {}

  // ---------------------------------------------------------------------------------------------
  // Autenticación
  // ---------------------------------------------------------------------------------------------

  getAuthState(userId: string): Promise<AuthState | null> {
    return this.prisma.user.findUnique({ where: { id: userId }, select: AUTH_STATE_SELECT });
  }

  /**
   * Invalida todos los tokens emitidos (access y refresh) del usuario. Lo usan la suspensión, el
   * cambio de rol y, desde el flujo de cuenta, el cambio/restablecimiento de contraseña.
   */
  async bumpTokenVersion(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });
  }

  /** Marca actividad, sin escribir más de una vez cada 5 minutos. Nunca falla la petición. */
  async touchLastSeen(state: Pick<AuthState, 'id' | 'lastSeenAt'>, now = new Date()) {
    if (state.lastSeenAt && now.getTime() - state.lastSeenAt.getTime() < LAST_SEEN_THROTTLE_MS) {
      return;
    }
    await this.prisma.user
      .update({ where: { id: state.id }, data: { lastSeenAt: now } })
      .catch(() => undefined);
  }

  // ---------------------------------------------------------------------------------------------
  // Tipo de usuario
  // ---------------------------------------------------------------------------------------------

  /**
   * El usuario elige su tipo. Los libres se aplican al instante y anulan cualquier solicitud
   * pendiente; los que requieren aprobación quedan en `requestedAccountType` y el tipo actual no
   * cambia hasta que un ADMIN decida. `null` quita el tipo (y la solicitud).
   */
  async chooseAccountType(userId: string, type: AccountType | null): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { accountType: true },
    });
    if (!user) throw new NotFoundException('Usuario no encontrado');

    if (type !== null && requiresApproval(type) && user.accountType !== type) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { requestedAccountType: type, accountTypeRequestedAt: new Date() },
      });
      return;
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { accountType: type, requestedAccountType: null, accountTypeRequestedAt: null },
    });
  }

  /** Cola de solicitudes de tipo pendientes, la más antigua primero. */
  async listAccountTypeRequests(query: {
    cursor?: string;
    limit?: number;
  }): Promise<CursorPage<AdminUserRow>> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor, isCreatedCursor) : null;
    const rows = await this.prisma.user.findMany({
      where: {
        requestedAccountType: { not: null },
        ...(cursor
          ? {
              OR: [
                { accountTypeRequestedAt: { gt: new Date(cursor.c) } },
                { accountTypeRequestedAt: new Date(cursor.c), id: { gt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ accountTypeRequestedAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      select: ADMIN_ROW_SELECT,
    });
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await this.toAdminRows(page),
      nextCursor:
        hasMore && last?.accountTypeRequestedAt
          ? encodeCursor({ c: last.accountTypeRequestedAt.toISOString(), id: last.id })
          : null,
    };
  }

  /** Aprueba o rechaza la solicitud pendiente. Devuelve el tipo que se pidió. */
  async resolveAccountTypeRequest(userId: string, approve: boolean): Promise<AccountType> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { requestedAccountType: true },
    });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (!user.requestedAccountType) {
      throw new ConflictException('El usuario no tiene una solicitud de tipo pendiente');
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(approve ? { accountType: user.requestedAccountType } : {}),
        requestedAccountType: null,
        accountTypeRequestedAt: null,
      },
    });
    return user.requestedAccountType;
  }

  // ---------------------------------------------------------------------------------------------
  // Estado de la cuenta y rol
  // ---------------------------------------------------------------------------------------------

  /** Suspensión temporal: corta todas las sesiones al instante (`tokenVersion`). */
  async suspend(userId: string, until: Date, reason: string): Promise<void> {
    if (until.getTime() <= Date.now()) {
      throw new BadRequestException('La fecha de fin de la suspensión debe ser futura');
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        status: AccountStatus.SUSPENDED,
        suspendedUntil: until,
        statusReason: reason,
        tokenVersion: { increment: 1 },
      },
    });
  }

  async reactivate(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { status: AccountStatus.ACTIVE, suspendedUntil: null, statusReason: null },
    });
  }

  /**
   * Baja definitiva (etapa 2): corta las sesiones y programa el desmonte del contenido en
   * `teardownAt`. Reversible con `unban` mientras el desmonte no haya corrido.
   */
  async ban(userId: string, reason: string, teardownAt: Date): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        status: AccountStatus.BANNED,
        statusReason: reason,
        suspendedUntil: null,
        bannedAt: new Date(),
        teardownAt,
        tokenVersion: { increment: 1 },
      },
    });
  }

  /** Deshace una baja que aún no se desmontó; `409` si ya es irreversible. */
  async unban(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { status: true, teardownDoneAt: true, teardownAt: true },
    });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (user.status !== AccountStatus.BANNED) {
      throw new ConflictException('La cuenta no está dada de baja');
    }
    if (user.teardownDoneAt) {
      throw new ConflictException(
        'El contenido de esta cuenta ya se desmontó; no se puede revertir',
      );
    }
    // Atómico: solo antes de `teardownAt` (después el job puede estar borrando archivos).
    const { count } = await this.prisma.user.updateMany({
      where: {
        id: userId,
        status: AccountStatus.BANNED,
        teardownDoneAt: null,
        teardownAt: { gt: new Date() },
      },
      data: {
        status: AccountStatus.ACTIVE,
        statusReason: null,
        bannedAt: null,
        teardownAt: null,
        tokenVersion: { increment: 1 },
      },
    });
    if (count === 0) {
      throw new ConflictException('El plazo para revertir esta baja ya venció');
    }
  }

  /** Cuentas dadas de baja cuyo desmonte ya venció y aún no corrió (nunca un ADMIN). */
  async listDueTeardowns(now: Date, limit: number): Promise<string[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        status: AccountStatus.BANNED,
        teardownAt: { lte: now },
        teardownDoneAt: null,
        role: { not: Role.ADMIN },
      },
      select: { id: true },
      orderBy: { teardownAt: 'asc' },
      take: limit,
    });
    return rows.map((row) => row.id);
  }

  /** Estado de la cuenta para decidir si el desmonte sigue vigente. */
  async getTeardownState(userId: string): Promise<{
    status: AccountStatus;
    teardownAt: Date | null;
    teardownDoneAt: Date | null;
  } | null> {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { status: true, teardownAt: true, teardownDoneAt: true },
    });
  }

  /**
   * Desmonta el contenido y la información de una cuenta dada de baja: borra publicaciones,
   * comentarios, interacciones, seguimientos, biblioteca y vacía los mensajes; anonimiza la fila
   * de usuario (se conserva para no romper reportes ni auditoría). Idempotente. Los archivos de
   * S3 los borra quien llama **antes** (así un fallo de S3 deja la cuenta pendiente, no a medias).
   * Excepción deliberada a la regla 7: es el ciclo de vida de la cuenta, un solo lugar y una
   * sola transacción.
   */
  async teardown(userId: string): Promise<void> {
    const anonymous = `eliminado-${userId}`;
    await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user || user.status !== AccountStatus.BANNED || user.teardownDoneAt) return;
      await tx.comment.deleteMany({ where: { authorId: userId } });
      await tx.post.deleteMany({ where: { authorId: userId } });
      await tx.like.deleteMany({ where: { userId } });
      await tx.savedPost.deleteMany({ where: { userId } });
      await tx.follow.deleteMany({
        where: { OR: [{ followerId: userId }, { followedId: userId }] },
      });
      await tx.fileAsset.deleteMany({ where: { ownerId: userId } });
      await tx.folder.deleteMany({ where: { userId } });
      await tx.verification.deleteMany({ where: { userId } });
      await tx.emailCode.deleteMany({ where: { userId } });
      await tx.message.updateMany({
        where: { senderId: userId },
        data: { body: null, imageKey: null, deletedAt: new Date() },
      });
      await tx.user.update({
        where: { id: userId },
        data: {
          email: `${anonymous}@micelio.invalid`,
          cedula: anonymous,
          username: anonymous,
          name: null,
          bio: null,
          avatarKey: null,
          bannerKey: null,
          passwordHash: '!',
          searchText: '',
          accountType: null,
          requestedAccountType: null,
          isPublic: false,
          tokenVersion: { increment: 1 },
          teardownDoneAt: new Date(),
        },
      });
    });
  }

  /** Cambia el rol de plataforma y cierra las sesiones abiertas (el rol viaja en el token). */
  async setRole(userId: string, role: Role): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { role, tokenVersion: { increment: 1 } },
    });
  }

  /** ADMIN activos (sin suspensión vigente), para no dejar la plataforma sin administradores. */
  async countActiveAdmins(): Promise<number> {
    const admins = await this.prisma.user.findMany({
      where: { role: Role.ADMIN, status: { not: AccountStatus.BANNED } },
      select: { status: true, suspendedUntil: true },
    });
    return admins.filter((a) => effectiveStatus(a) === AccountStatus.ACTIVE).length;
  }

  // ---------------------------------------------------------------------------------------------
  // Verificado
  // ---------------------------------------------------------------------------------------------

  /** Ids (del conjunto dado) que tienen un verificado vigente ahora. Una sola consulta. */
  async verifiedUserIds(userIds: string[], now = new Date()): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await this.prisma.verification.findMany({
      where: {
        userId: { in: userIds },
        revokedAt: null,
        startsAt: { lte: now },
        expiresAt: { gt: now },
      },
      select: { userId: true },
    });
    return new Set(rows.map((r) => r.userId));
  }

  async getActiveVerification(userId: string, now = new Date()): Promise<Verification | null> {
    const rows = await this.prisma.verification.findMany({
      where: { userId, revokedAt: null, startsAt: { lte: now }, expiresAt: { gt: now } },
      orderBy: { expiresAt: 'desc' },
      take: 1,
    });
    return rows[0] ?? null;
  }

  /**
   * Regalo de verificado del admin. Reemplaza cualquier regalo vigente anterior (lo revoca) para
   * que solo haya un periodo `ADMIN_GRANT` activo; una suscripción vigente no se toca.
   */
  async grantVerification(
    userId: string,
    expiresAt: Date,
    grantedById: string,
  ): Promise<Verification> {
    if (expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('La fecha de vencimiento del verificado debe ser futura');
    }
    const now = new Date();
    const [, created] = await this.prisma.$transaction([
      this.prisma.verification.updateMany({
        where: {
          userId,
          source: VerificationSource.ADMIN_GRANT,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        data: { revokedAt: now },
      }),
      this.prisma.verification.create({
        data: {
          userId,
          source: VerificationSource.ADMIN_GRANT,
          startsAt: now,
          expiresAt,
          grantedById,
        },
      }),
    ]);
    return created;
  }

  /** Revoca todo periodo vigente. Devuelve cuántos se revocaron (0 = no estaba verificado). */
  async revokeVerification(userId: string): Promise<number> {
    const now = new Date();
    const { count } = await this.prisma.verification.updateMany({
      where: { userId, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now },
    });
    return count;
  }

  // ---------------------------------------------------------------------------------------------
  // Panel de administración
  // ---------------------------------------------------------------------------------------------

  /**
   * Búsqueda del panel: `q` coincide (sin distinguir mayúsculas) con nombre, username o correo, y
   * de forma exacta con la cédula. Orden: más recientes primero.
   */
  async searchForAdmin(query: AdminUserSearch): Promise<CursorPage<AdminUserRow>> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor, isCreatedCursor) : null;
    const q = query.q?.trim();

    const where: Prisma.UserWhereInput = {
      ...(query.role ? { role: query.role } : {}),
      ...(query.accountType ? { accountType: query.accountType } : {}),
      ...this.statusFilter(query.status),
      ...(q
        ? {
            AND: [
              {
                OR: [
                  { name: { contains: q, mode: 'insensitive' } },
                  { username: { contains: q, mode: 'insensitive' } },
                  { email: { contains: q, mode: 'insensitive' } },
                  { cedula: q },
                ],
              },
            ],
          }
        : {}),
      ...(cursor
        ? {
            OR: [
              { createdAt: { lt: new Date(cursor.c) } },
              { createdAt: new Date(cursor.c), id: { lt: cursor.id } },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.user.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: ADMIN_ROW_SELECT,
    });
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await this.toAdminRows(page),
      nextCursor:
        hasMore && last ? encodeCursor({ c: last.createdAt.toISOString(), id: last.id }) : null,
    };
  }

  /** `username` de varios usuarios (p. ej. actores de la auditoría). Ausente = ya no existe. */
  async usernamesByIds(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, username: true },
    });
    return new Map(rows.map((r) => [r.id, r.username]));
  }

  /** Datos de perfil que el panel muestra en la ficha aunque el perfil sea privado. */
  async getProfileExtras(userId: string): Promise<{ bio: string | null; isPublic: boolean }> {
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { bio: true, isPublic: true },
    });
    if (!row) throw new NotFoundException('Usuario no encontrado');
    return row;
  }

  async getAdminRow(userId: string): Promise<AdminUserRow> {
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: ADMIN_ROW_SELECT,
    });
    if (!row) throw new NotFoundException('Usuario no encontrado');
    const [mapped] = await this.toAdminRows([row]);
    return mapped;
  }

  /**
   * Filtro por estado *efectivo*: una suspensión vencida cuenta como `ACTIVE`, igual que en la
   * autenticación, para que el panel no muestre como suspendido a quien ya puede entrar.
   */
  private statusFilter(status?: AccountStatus): Prisma.UserWhereInput {
    if (!status) return {};
    const now = new Date();
    if (status === AccountStatus.SUSPENDED) {
      return { status: AccountStatus.SUSPENDED, suspendedUntil: { gt: now } };
    }
    if (status === AccountStatus.ACTIVE) {
      return {
        OR: [
          { status: AccountStatus.ACTIVE },
          { status: AccountStatus.SUSPENDED, suspendedUntil: { lte: now } },
        ],
      };
    }
    return { status };
  }

  private async toAdminRows(rows: AdminRowRecord[]): Promise<AdminUserRow[]> {
    const verified = await this.verifiedUserIds(rows.map((r) => r.id));
    return Promise.all(
      rows.map(async ({ avatarKey, ...row }) => ({
        ...row,
        name: row.name ?? '',
        status: effectiveStatus(row),
        avatarUrl: avatarKey ? await this.storageService.getSignedDownloadUrl(avatarKey) : null,
        isVerified: verified.has(row.id),
      })),
    );
  }
}
