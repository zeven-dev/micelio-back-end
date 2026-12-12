import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccountStatus, AdminAuditAction, Prisma, Role } from '@prisma/client';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.util';
import { CursorPage, DEFAULT_PAGE_LIMIT } from '../common/dto/cursor-pagination.dto';
import { PrismaService } from '../prisma/prisma.service';
import { AdminUserRow, UserAccountsService } from '../users/user-accounts.service';
import { UsersService } from '../users/users.service';
import { AdminAuditEntryDto, AdminAuditQueryDto } from './dto/admin-audit.dto';
import {
  AdminUserDetailDto,
  AdminUsersQueryDto,
  GrantVerificationDto,
  SuspendUserDto,
  UpdateUserRoleDto,
} from './dto/admin-user.dto';

const TARGET_USER = 'USER';

interface AuditCursor {
  c: string;
  id: string;
}

function isAuditCursor(value: unknown): value is AuditCursor {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AuditCursor).c === 'string' &&
    typeof (value as AuditCursor).id === 'string' &&
    !Number.isNaN(Date.parse((value as AuditCursor).c))
  );
}

/**
 * Etapa 1 del panel de administración: usuarios, rol, suspensión, verificado, solicitudes de
 * tipo y auditoría. Los datos de usuario se leen y escriben por `UserAccountsService`/
 * `UsersService` (regla 7); la única tabla propia de este módulo es `admin_audit_logs`, y **toda**
 * acción que cambia algo deja una fila ahí en la misma petición.
 */
@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly usersService: UsersService,
    private readonly accounts: UserAccountsService,
  ) {}

  listUsers(query: AdminUsersQueryDto): Promise<CursorPage<AdminUserRow>> {
    return this.accounts.searchForAdmin(query);
  }

  async getUser(userId: string, adminId: string): Promise<AdminUserDetailDto> {
    const row = await this.accounts.getAdminRow(userId);
    const [views, extras, verification] = await Promise.all([
      this.usersService.getPublicViewsByIds([userId], adminId),
      this.accounts.getProfileExtras(userId),
      this.accounts.getActiveVerification(userId),
    ]);
    const view = views.get(userId);
    return {
      ...row,
      ...extras,
      verification: verification
        ? {
            source: verification.source,
            startsAt: verification.startsAt,
            expiresAt: verification.expiresAt,
            grantedById: verification.grantedById,
          }
        : null,
      postsCount: view?.postsCount ?? 0,
      notesCount: view?.notesCount ?? 0,
      followersCount: view?.followersCount ?? 0,
      followingCount: view?.followingCount ?? 0,
    };
  }

  async changeRole(adminId: string, userId: string, dto: UpdateUserRoleDto) {
    this.assertNotSelf(adminId, userId, 'cambiar tu propio rol');
    const target = await this.accounts.getAdminRow(userId);
    if (target.role === dto.role) {
      return this.getUser(userId, adminId);
    }
    if (target.role === Role.ADMIN) {
      await this.assertAnotherActiveAdminRemains(target);
    }
    await this.accounts.setRole(userId, dto.role);
    await this.audit(adminId, AdminAuditAction.USER_ROLE_CHANGED, userId, dto.reason, {
      from: target.role,
      to: dto.role,
    });
    return this.getUser(userId, adminId);
  }

  async suspend(adminId: string, userId: string, dto: SuspendUserDto) {
    this.assertNotSelf(adminId, userId, 'suspender tu propia cuenta');
    const target = await this.accounts.getAdminRow(userId);
    if (target.status === AccountStatus.BANNED) {
      throw new ConflictException('La cuenta está dada de baja; no se puede suspender');
    }
    if (target.role === Role.ADMIN) {
      await this.assertAnotherActiveAdminRemains(target);
    }
    await this.accounts.suspend(userId, dto.until, dto.reason);
    await this.audit(adminId, AdminAuditAction.USER_SUSPENDED, userId, dto.reason, {
      until: dto.until.toISOString(),
    });
    return this.getUser(userId, adminId);
  }

  async reactivate(adminId: string, userId: string, reason?: string) {
    const target = await this.accounts.getAdminRow(userId);
    if (target.status !== AccountStatus.SUSPENDED) {
      throw new ConflictException('La cuenta no tiene una suspensión vigente');
    }
    await this.accounts.reactivate(userId);
    await this.audit(adminId, AdminAuditAction.USER_REACTIVATED, userId, reason, {
      wasSuspendedUntil: target.suspendedUntil?.toISOString() ?? null,
    });
    return this.getUser(userId, adminId);
  }

  async grantVerification(adminId: string, userId: string, dto: GrantVerificationDto) {
    await this.accounts.getAdminRow(userId);
    await this.accounts.grantVerification(userId, dto.expiresAt, adminId);
    await this.audit(adminId, AdminAuditAction.USER_VERIFIED, userId, dto.reason, {
      expiresAt: dto.expiresAt.toISOString(),
    });
    return this.getUser(userId, adminId);
  }

  async revokeVerification(adminId: string, userId: string, reason?: string) {
    await this.accounts.getAdminRow(userId);
    const revoked = await this.accounts.revokeVerification(userId);
    if (revoked === 0) {
      throw new NotFoundException('El usuario no tiene un verificado vigente');
    }
    await this.audit(adminId, AdminAuditAction.USER_UNVERIFIED, userId, reason, { revoked });
    return this.getUser(userId, adminId);
  }

  listAccountTypeRequests(query: { cursor?: string; limit?: number }) {
    return this.accounts.listAccountTypeRequests(query);
  }

  async resolveAccountTypeRequest(
    adminId: string,
    userId: string,
    approve: boolean,
    reason?: string,
  ) {
    const before = await this.accounts.getAdminRow(userId);
    const requested = await this.accounts.resolveAccountTypeRequest(userId, approve);
    await this.audit(
      adminId,
      approve ? AdminAuditAction.ACCOUNT_TYPE_APPROVED : AdminAuditAction.ACCOUNT_TYPE_REJECTED,
      userId,
      reason,
      { requested, previous: before.accountType },
    );
    return this.getUser(userId, adminId);
  }

  async listAudit(query: AdminAuditQueryDto): Promise<CursorPage<AdminAuditEntryDto>> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor, isAuditCursor) : null;
    const rows = await this.prisma.adminAuditLog.findMany({
      where: {
        ...(query.actorId ? { actorId: query.actorId } : {}),
        ...(query.targetId ? { targetId: query.targetId } : {}),
        ...(query.action ? { action: query.action } : {}),
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: new Date(cursor.c) } },
                { createdAt: new Date(cursor.c), id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const usernames = await this.accounts.usernamesByIds(
      page.flatMap((r) => (r.targetType === TARGET_USER ? [r.actorId, r.targetId] : [r.actorId])),
    );
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        id: r.id,
        actorId: r.actorId,
        actorUsername: usernames.get(r.actorId) ?? null,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        targetUsername: r.targetType === TARGET_USER ? (usernames.get(r.targetId) ?? null) : null,
        reason: r.reason,
        metadata: (r.metadata as Record<string, unknown> | null) ?? null,
        createdAt: r.createdAt,
      })),
      nextCursor:
        hasMore && last ? encodeCursor({ c: last.createdAt.toISOString(), id: last.id }) : null,
    };
  }

  /**
   * Deja rastro de que un admin leyó chats ajenos (`CHAT_VIEWED`). Lo llama `chat` en sus
   * endpoints de solo lectura para admin: leer es una acción sensible y no puede ser invisible.
   */
  async recordChatView(
    adminId: string,
    targetType: 'USER' | 'CONVERSATION',
    targetId: string,
    metadata: Prisma.InputJsonObject = {},
  ): Promise<void> {
    await this.prisma.adminAuditLog.create({
      data: {
        actorId: adminId,
        action: AdminAuditAction.CHAT_VIEWED,
        targetType,
        targetId,
        reason: null,
        metadata,
      },
    });
  }

  /**
   * Auditoría genérica para los módulos de la etapa 2 (reportes, soporte): toda acción que
   * cambia algo deja una fila, con el tipo de objetivo que corresponda.
   */
  async recordAction(
    actorId: string,
    action: AdminAuditAction,
    targetType: string,
    targetId: string,
    reason: string | null | undefined,
    metadata: Prisma.InputJsonObject = {},
  ): Promise<void> {
    await this.prisma.adminAuditLog.create({
      data: { actorId, action, targetType, targetId, reason: reason ?? null, metadata },
    });
  }

  private async audit(
    actorId: string,
    action: AdminAuditAction,
    targetId: string,
    reason: string | undefined,
    metadata: Prisma.InputJsonObject,
  ): Promise<void> {
    await this.prisma.adminAuditLog.create({
      data: {
        actorId,
        action,
        targetType: TARGET_USER,
        targetId,
        reason: reason ?? null,
        metadata,
      },
    });
  }

  private assertNotSelf(adminId: string, userId: string, what: string): void {
    if (adminId === userId) {
      throw new BadRequestException(`No puedes ${what} desde el panel`);
    }
  }

  /** Nunca dejar la plataforma sin un ADMIN activo. */
  private async assertAnotherActiveAdminRemains(target: AdminUserRow): Promise<void> {
    const active = await this.accounts.countActiveAdmins();
    const targetCounts = target.status === AccountStatus.ACTIVE ? 1 : 0;
    if (active - targetCounts < 1) {
      throw new ConflictException('Debe quedar al menos un administrador activo');
    }
  }
}
