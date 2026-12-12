import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AdminAuditAction, Role, SupportGrant, SupportScope } from '@prisma/client';
import { AdminService } from '../admin/admin.service';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { CreateSupportGrantDto, SupportGrantDto } from './dto/moderation.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_GRANT_DAYS = 30;

/** Delegaciones de ADMIN a SUPPORT por ámbito y con vencimiento. */
@Injectable()
export class SupportGrantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly usersService: UsersService,
    private readonly adminService: AdminService,
  ) {}

  /** ¿Tiene `userId` un grant vigente (no vencido ni revocado) de este ámbito? */
  async hasActiveGrant(userId: string, scope: SupportScope, now = new Date()): Promise<boolean> {
    const count = await this.prisma.supportGrant.count({
      where: { supportUserId: userId, scope, revokedAt: null, expiresAt: { gt: now } },
    });
    return count > 0;
  }

  async create(adminId: string, dto: CreateSupportGrantDto): Promise<SupportGrantDto> {
    const target = await this.usersService.findById(dto.supportUserId);
    if (!target) throw new NotFoundException('Usuario no encontrado');
    if (target.role !== Role.SUPPORT) {
      throw new BadRequestException('Solo se delegan ámbitos a cuentas con rol de soporte');
    }
    const grant = await this.prisma.supportGrant.create({
      data: {
        supportUserId: target.id,
        scope: dto.scope ?? SupportScope.REPORTS,
        grantedById: adminId,
        expiresAt: new Date(Date.now() + (dto.days ?? DEFAULT_GRANT_DAYS) * DAY_MS),
      },
    });
    await this.adminService.recordAction(
      adminId,
      AdminAuditAction.SUPPORT_GRANT_CREATED,
      'USER',
      target.id,
      null,
      { grantId: grant.id, scope: grant.scope, expiresAt: grant.expiresAt.toISOString() },
    );
    return (await this.toDtos([grant], adminId))[0];
  }

  /** Vigentes por defecto; con `includeInactive`, también vencidos y revocados. */
  async list(adminId: string, includeInactive: boolean): Promise<SupportGrantDto[]> {
    const rows = await this.prisma.supportGrant.findMany({
      where: includeInactive ? {} : { revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return this.toDtos(rows, adminId);
  }

  async revoke(adminId: string, id: string): Promise<SupportGrantDto> {
    const grant = await this.prisma.supportGrant.findUnique({ where: { id } });
    if (!grant) throw new NotFoundException('Delegación no encontrada');
    if (!grant.revokedAt) {
      await this.prisma.supportGrant.update({ where: { id }, data: { revokedAt: new Date() } });
      await this.adminService.recordAction(
        adminId,
        AdminAuditAction.SUPPORT_GRANT_REVOKED,
        'USER',
        grant.supportUserId,
        null,
        { grantId: id, scope: grant.scope },
      );
    }
    const fresh = await this.prisma.supportGrant.findUniqueOrThrow({ where: { id } });
    return (await this.toDtos([fresh], adminId))[0];
  }

  private async toDtos(rows: SupportGrant[], viewerId: string): Promise<SupportGrantDto[]> {
    const views = await this.usersService.getPublicViewsByIds(
      rows.map((r) => r.supportUserId),
      viewerId,
    );
    const now = Date.now();
    return rows.map((row) => {
      const view = views.get(row.supportUserId);
      return {
        id: row.id,
        scope: row.scope,
        supportUser: view
          ? { id: view.id, username: view.username, name: view.name, avatarUrl: view.avatarUrl }
          : null,
        expiresAt: row.expiresAt,
        revokedAt: row.revokedAt,
        createdAt: row.createdAt,
        active: !row.revokedAt && row.expiresAt.getTime() > now,
      };
    });
  }
}
