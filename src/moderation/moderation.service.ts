import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  AccountStatus,
  AdminAuditAction,
  ModerationAction,
  Report,
  ReportStatus,
  ReportTargetType,
  Role,
} from '@prisma/client';
import { AdminService } from '../admin/admin.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ChatService } from '../chat/chat.service';
import { CursorPage } from '../common/dto/cursor-pagination.dto';
import { DOMAIN_EVENTS, ModerationNoticeEvent, ReportResolvedEvent } from '../events/domain-events';
import { PostInteractionsService } from '../posts/post-interactions.service';
import { PostsService } from '../posts/posts.service';
import { PrismaService } from '../prisma/prisma.service';
import { AdminReportDto } from '../reports/dto/report.dto';
import { ReportsService } from '../reports/reports.service';
import { UserAccountsService } from '../users/user-accounts.service';
import {
  AdminReportDetailDto,
  ReportsQueryDto,
  ResolveReportDto,
  ResolveReportResultDto,
} from './dto/moderation.dto';

export const DEFAULT_TEARDOWN_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_HIDE_REASON = 'Incumple las normas de la comunidad';
/** Una suspensión por reporte no puede pasar de aquí; lo definitivo es la baja. */
const MAX_SUSPENSION_DAYS = 365;

/** Acciones que SUPPORT (con grant de REPORTS) puede tomar. El resto es solo ADMIN. */
const SUPPORT_ACTIONS: ModerationAction[] = [ModerationAction.DISMISS, ModerationAction.WARN];

/**
 * Cola de moderación (admin etapa 2). Orquesta: lee la cola de `reports`, ejecuta la acción en
 * el dominio dueño del contenido (`posts`, `chat`, `users`) y deja siempre una fila de auditoría.
 * Las reglas de rol viven **aquí** (no solo en el controlador): SUPPORT solo puede descartar o
 * advertir; ocultar, suspender y dar de baja son solo ADMIN.
 */
@Injectable()
export class ModerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: ReportsService,
    private readonly postsService: PostsService,
    private readonly interactions: PostInteractionsService,
    private readonly chatService: ChatService,
    private readonly accounts: UserAccountsService,
    private readonly adminService: AdminService,
    private readonly configService: ConfigService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ---------------------------------------------------------------------------------------------
  // Cola
  // ---------------------------------------------------------------------------------------------

  async list(
    actor: AuthenticatedUser,
    query: ReportsQueryDto,
  ): Promise<CursorPage<AdminReportDto>> {
    const page = await this.reports.list(query);
    const hidden = await this.hiddenTargets(page.items);
    return {
      items: await this.reports.toAdminDtos(
        page.items,
        actor.id,
        actor.role === Role.ADMIN,
        hidden,
      ),
      nextCursor: page.nextCursor,
    };
  }

  async get(actor: AuthenticatedUser, id: string): Promise<AdminReportDetailDto> {
    const report = await this.reports.getOrFail(id);
    return this.toDetail(actor, report);
  }

  private async toDetail(actor: AuthenticatedUser, report: Report): Promise<AdminReportDetailDto> {
    const hidden = await this.hiddenTargets([report]);
    const [dto] = await this.reports.toAdminDtos(
      [report],
      actor.id,
      actor.role === Role.ADMIN,
      hidden,
    );
    const post =
      report.targetType === ReportTargetType.POST
        ? await this.postsService.findOneForModeration(report.targetId, actor.id).catch(() => null)
        : null;
    return { ...dto, post };
  }

  // ---------------------------------------------------------------------------------------------
  // Resolver
  // ---------------------------------------------------------------------------------------------

  async resolve(
    actor: AuthenticatedUser,
    id: string,
    dto: ResolveReportDto,
  ): Promise<ResolveReportResultDto> {
    const isAdmin = actor.role === Role.ADMIN;
    if (!isAdmin && !SUPPORT_ACTIONS.includes(dto.action)) {
      throw new ForbiddenException('Solo un administrador puede tomar esta medida');
    }
    const report = await this.reports.getOrFail(id);
    if (report.status !== ReportStatus.OPEN) {
      throw new ConflictException('Este reporte ya fue resuelto');
    }
    await this.assertActionApplies(actor, report, dto);

    // Se reclama el reporte antes de actuar (atómico): dos moderadores no ejecutan dos veces.
    const note = dto.note?.trim() || null;
    await this.reports.close(id, actor.id, dto.action, note);
    try {
      await this.execute(actor, report, dto);
    } catch (error) {
      // Si la medida falló, el reporte vuelve a la cola en vez de quedar "resuelto" sin efecto.
      await this.prisma.report.updateMany({
        where: { id, status: { not: ReportStatus.OPEN } },
        data: {
          status: ReportStatus.OPEN,
          action: null,
          resolutionNote: null,
          resolvedById: null,
          resolvedAt: null,
        },
      });
      throw error;
    }

    const siblings = await this.reports.closeSiblings(report, actor.id, dto.action, note);
    const actioned = dto.action !== ModerationAction.DISMISS;
    for (const closed of [report, ...siblings]) {
      this.eventEmitter.emit(DOMAIN_EVENTS.REPORT_RESOLVED, {
        reportId: closed.id,
        reporterId: closed.reporterId,
        actioned,
      } satisfies ReportResolvedEvent);
    }
    await this.adminService.recordAction(
      actor.id,
      AdminAuditAction.REPORT_RESOLVED,
      'REPORT',
      id,
      note,
      {
        action: dto.action,
        targetType: report.targetType,
        targetId: report.targetId,
        siblings: siblings.map((s) => s.id),
      },
    );
    return { report: await this.get(actor, id), closedSiblings: siblings.length };
  }

  /** Validaciones previas a reclamar el reporte: nada se escribe si la medida no procede. */
  private async assertActionApplies(
    actor: AuthenticatedUser,
    report: Report,
    dto: ResolveReportDto,
  ): Promise<void> {
    if (dto.action === ModerationAction.HIDE && report.targetType === ReportTargetType.USER) {
      throw new BadRequestException('Una cuenta no se oculta: suspéndela o dala de baja');
    }
    if (dto.action === ModerationAction.SUSPEND) {
      if (!dto.until || dto.until.getTime() <= Date.now()) {
        throw new BadRequestException('La suspensión necesita una fecha de fin futura');
      }
      if (dto.until.getTime() > Date.now() + MAX_SUSPENSION_DAYS * DAY_MS) {
        throw new BadRequestException('Una suspensión temporal no puede pasar de un año');
      }
    }
    // Nadie resuelve un reporte sobre sí mismo ni uno que él mismo hizo (ni siquiera descartarlo).
    if (report.targetOwnerId === actor.id || report.reporterId === actor.id) {
      throw new ForbiddenException('No puedes resolver un reporte en el que participas');
    }
    // Un ADMIN solo se modera por otro canal: ni advertir, ocultar ni suspender desde la cola.
    if (dto.action !== ModerationAction.DISMISS) {
      const owner = await this.prisma.user.findUnique({
        where: { id: report.targetOwnerId },
        select: { role: true },
      });
      if (owner?.role === Role.ADMIN) {
        throw new BadRequestException('No se puede sancionar a una cuenta de administración');
      }
    }
  }

  private async execute(
    actor: AuthenticatedUser,
    report: Report,
    dto: ResolveReportDto,
  ): Promise<void> {
    const message = dto.userMessage?.trim() || undefined;
    switch (dto.action) {
      case ModerationAction.DISMISS:
        return;
      case ModerationAction.WARN:
        this.notice(report, 'WARNING', message);
        await this.adminService.recordAction(
          actor.id,
          AdminAuditAction.USER_WARNED,
          'USER',
          report.targetOwnerId,
          dto.note,
          { reportId: report.id },
        );
        return;
      case ModerationAction.HIDE:
        await this.hide(actor, report, message ?? DEFAULT_HIDE_REASON, dto.note);
        return;
      case ModerationAction.SUSPEND:
        await this.adminService.suspend(actor.id, report.targetOwnerId, {
          until: dto.until!,
          reason: message ?? dto.note ?? DEFAULT_HIDE_REASON,
        });
        return;
      case ModerationAction.BAN:
        await this.ban(actor, report.targetOwnerId, message ?? dto.note ?? DEFAULT_HIDE_REASON);
        return;
    }
  }

  private async hide(
    actor: AuthenticatedUser,
    report: Report,
    reason: string,
    note: string | undefined,
  ): Promise<void> {
    await this.setHidden(report.targetType, report.targetId, reason);
    this.notice(
      report,
      'CONTENT_HIDDEN',
      reason,
      report.targetType === ReportTargetType.POST ? report.targetId : undefined,
    );
    await this.adminService.recordAction(
      actor.id,
      AdminAuditAction.CONTENT_HIDDEN,
      report.targetType,
      report.targetId,
      note ?? reason,
      { reportId: report.id, ownerId: report.targetOwnerId },
    );
  }

  private notice(
    report: Report,
    kind: ModerationNoticeEvent['kind'],
    message?: string,
    postId?: string,
  ): void {
    this.eventEmitter.emit(DOMAIN_EVENTS.MODERATION_NOTICE, {
      recipientId: report.targetOwnerId,
      kind,
      reportId: report.id,
      postId,
      message,
    } satisfies ModerationNoticeEvent);
  }

  // ---------------------------------------------------------------------------------------------
  // Ocultar / mostrar contenido
  // ---------------------------------------------------------------------------------------------

  /** `reason` = ocultar; `null` = volver a mostrar. */
  private async setHidden(
    type: ReportTargetType,
    id: string,
    reason: string | null,
  ): Promise<void> {
    switch (type) {
      case ReportTargetType.POST: {
        if (!(await this.postsService.findModerationRef(id))) {
          throw new NotFoundException('Publicación no encontrada');
        }
        return this.postsService.setHidden(id, reason);
      }
      case ReportTargetType.COMMENT: {
        if (!(await this.interactions.findCommentModerationRef(id))) {
          throw new NotFoundException('Comentario no encontrado');
        }
        return this.interactions.setCommentHidden(id, reason);
      }
      case ReportTargetType.MESSAGE: {
        if (!(await this.chatService.findMessageModerationRef(id))) {
          throw new NotFoundException('Mensaje no encontrado');
        }
        return this.chatService.setMessageHidden(id, reason);
      }
      default:
        throw new BadRequestException('Este tipo de objetivo no se puede ocultar');
    }
  }

  async unhide(
    actor: AuthenticatedUser,
    type: ReportTargetType,
    id: string,
    reason?: string,
  ): Promise<{ ok: true }> {
    await this.setHidden(type, id, null);
    await this.adminService.recordAction(
      actor.id,
      AdminAuditAction.CONTENT_UNHIDDEN,
      type,
      id,
      reason,
    );
    return { ok: true };
  }

  private async hiddenTargets(reports: Report[]): Promise<Set<string>> {
    const hidden = new Set<string>();
    await Promise.all(
      reports.map(async (r) => {
        let isHidden = false;
        if (r.targetType === ReportTargetType.POST) {
          isHidden = !!(await this.postsService.findModerationRef(r.targetId))?.hiddenAt;
        } else if (r.targetType === ReportTargetType.COMMENT) {
          isHidden = !!(await this.interactions.findCommentModerationRef(r.targetId))?.hiddenAt;
        } else if (r.targetType === ReportTargetType.MESSAGE) {
          isHidden = !!(await this.chatService.findMessageModerationRef(r.targetId))?.hiddenAt;
        }
        if (isHidden) hidden.add(`${r.targetType}:${r.targetId}`);
      }),
    );
    return hidden;
  }

  // ---------------------------------------------------------------------------------------------
  // Baja definitiva
  // ---------------------------------------------------------------------------------------------

  /**
   * Baja definitiva (solo ADMIN, lo exige el controlador y se re-verifica por el rol del actor
   * en `resolve`). Corta sesiones ya; el contenido se desmonta a los `TEARDOWN_DELAY_DAYS` días
   * (`TeardownService`), y hasta entonces es reversible con `unban`.
   */
  async ban(actor: AuthenticatedUser, userId: string, reason: string): Promise<void> {
    if (actor.role !== Role.ADMIN) {
      throw new ForbiddenException('Solo un administrador puede dar de baja una cuenta');
    }
    if (actor.id === userId) {
      throw new BadRequestException('No puedes darte de baja desde el panel');
    }
    const target = await this.accounts.getAdminRow(userId);
    if (target.status === AccountStatus.BANNED) {
      throw new ConflictException('La cuenta ya está dada de baja');
    }
    if (target.role === Role.ADMIN) {
      throw new ConflictException('Quita primero el rol de administrador a esta cuenta');
    }
    const days = this.configService.get<number>('TEARDOWN_DELAY_DAYS') ?? DEFAULT_TEARDOWN_DAYS;
    const teardownAt = new Date(Date.now() + days * DAY_MS);
    await this.accounts.ban(userId, reason, teardownAt);
    await this.adminService.recordAction(
      actor.id,
      AdminAuditAction.USER_BANNED,
      'USER',
      userId,
      reason,
      { teardownAt: teardownAt.toISOString() },
    );
  }

  async unban(actor: AuthenticatedUser, userId: string, reason?: string): Promise<void> {
    if (actor.role !== Role.ADMIN) {
      throw new ForbiddenException('Solo un administrador puede revertir una baja');
    }
    await this.accounts.unban(userId);
    await this.adminService.recordAction(
      actor.id,
      AdminAuditAction.USER_UNBANNED,
      'USER',
      userId,
      reason,
    );
  }
}
