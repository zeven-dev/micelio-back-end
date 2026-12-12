import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AccountStatus,
  ModerationAction,
  Prisma,
  Report,
  ReportStatus,
  ReportTargetType,
} from '@prisma/client';
import { ChatService } from '../chat/chat.service';
import {
  CursorPage,
  CursorPaginationDto,
  DEFAULT_PAGE_LIMIT,
} from '../common/dto/cursor-pagination.dto';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.util';
import { PostInteractionsService } from '../posts/post-interactions.service';
import { PostsService } from '../posts/posts.service';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import {
  AdminReportDto,
  CreateReportDto,
  ReportCreatedDto,
  ReportPartyDto,
} from './dto/report.dto';

/** Tope de reportes por usuario en 24 h: frena el uso de los reportes como arma de acoso. */
export const REPORTS_PER_DAY = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

interface ReportCursor {
  c: string;
  id: string;
}

function isReportCursor(value: unknown): value is ReportCursor {
  const cursor = value as ReportCursor | null;
  return typeof cursor?.c === 'string' && typeof cursor?.id === 'string';
}

export interface ReportListQuery extends CursorPaginationDto {
  status?: ReportStatus;
  targetType?: ReportTargetType;
}

/**
 * Reportes de usuarios (admin etapa 2). Este servicio es dueño de la tabla `reports`: crea
 * reportes validando el objetivo por los servicios de cada dominio, y ofrece a `moderation` la
 * lectura de la cola y el cierre de reportes. Las acciones sobre el contenido NO viven aquí.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly usersService: UsersService,
    private readonly postsService: PostsService,
    private readonly interactions: PostInteractionsService,
    private readonly chatService: ChatService,
  ) {}

  async create(reporterId: string, dto: CreateReportDto): Promise<ReportCreatedDto> {
    const since = new Date(Date.now() - DAY_MS);
    const recent = await this.prisma.report.count({
      where: { reporterId, createdAt: { gte: since } },
    });
    if (recent >= REPORTS_PER_DAY) {
      throw new HttpException(
        'Enviaste demasiados reportes hoy; inténtalo de nuevo mañana',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const { ownerId, snapshot } = await this.resolveTarget(reporterId, dto);
    if (ownerId === reporterId) {
      throw new BadRequestException('No puedes reportar tu propio contenido');
    }

    try {
      const report = await this.prisma.report.create({
        data: {
          reporterId,
          targetType: dto.targetType,
          targetId: dto.targetId,
          targetOwnerId: ownerId,
          reason: dto.reason,
          details: dto.details?.trim() || null,
          snapshot,
        },
      });
      return { id: report.id, status: report.status, createdAt: report.createdAt };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Ya reportaste esto');
      }
      throw error;
    }
  }

  /** Valida que el objetivo exista y el reportero pueda verlo; devuelve su dueño y una copia. */
  private async resolveTarget(
    reporterId: string,
    dto: CreateReportDto,
  ): Promise<{ ownerId: string; snapshot: Prisma.InputJsonObject }> {
    switch (dto.targetType) {
      case ReportTargetType.POST: {
        const post = await this.postsService.getReportableSnapshot(dto.targetId, reporterId);
        return { ownerId: post.authorId, snapshot: post.snapshot };
      }
      case ReportTargetType.COMMENT: {
        const comment = await this.interactions.getReportableComment(dto.targetId, reporterId);
        return {
          ownerId: comment.authorId,
          snapshot: { postId: comment.postId, body: comment.body.slice(0, 500) },
        };
      }
      case ReportTargetType.USER: {
        const user = await this.usersService.findById(dto.targetId);
        if (!user || user.status === AccountStatus.BANNED) {
          throw new NotFoundException('Usuario no encontrado');
        }
        return {
          ownerId: user.id,
          snapshot: {
            username: user.username,
            name: user.name,
            bio: user.bio?.slice(0, 300) ?? null,
          },
        };
      }
      case ReportTargetType.MESSAGE: {
        const message = await this.chatService.getReportableMessage(dto.targetId, reporterId);
        return {
          ownerId: message.senderId,
          snapshot: { conversationId: message.conversationId, ...message.snapshot },
        };
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Cola (la usa `moderation`; los permisos los decide quien llama)
  // ---------------------------------------------------------------------------------------------

  async list(query: ReportListQuery): Promise<CursorPage<Report>> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor, isReportCursor) : null;
    const open = query.status === undefined || query.status === ReportStatus.OPEN;
    // La cola abierta va de la más antigua a la más nueva (se atiende en orden de llegada);
    // el historial, de lo más reciente a lo más viejo.
    const dir = open ? 'asc' : 'desc';
    const rows = await this.prisma.report.findMany({
      where: {
        status: query.status ?? ReportStatus.OPEN,
        ...(query.targetType ? { targetType: query.targetType } : {}),
        ...(cursor
          ? {
              OR: [
                { createdAt: { [open ? 'gt' : 'lt']: new Date(cursor.c) } },
                { createdAt: new Date(cursor.c), id: { [open ? 'gt' : 'lt']: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: dir }, { id: dir }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page,
      nextCursor:
        hasMore && last ? encodeCursor({ c: last.createdAt.toISOString(), id: last.id }) : null,
    };
  }

  async getOrFail(id: string): Promise<Report> {
    const report = await this.prisma.report.findUnique({ where: { id } });
    if (!report) throw new NotFoundException('Reporte no encontrado');
    return report;
  }

  countOpenOnTarget(targets: { targetType: ReportTargetType; targetId: string }[]) {
    return this.prisma.report
      .groupBy({
        by: ['targetType', 'targetId'],
        where: { status: ReportStatus.OPEN, OR: targets },
        _count: { _all: true },
      })
      .then(
        (rows) =>
          new Map(rows.map((row) => [`${row.targetType}:${row.targetId}`, row._count._all])),
      );
  }

  /**
   * Cierra un reporte abierto. Atómico: si dos moderadores lo resuelven a la vez, el segundo
   * recibe `409` (`updateMany` solo toca filas aún `OPEN`).
   */
  async close(
    id: string,
    resolverId: string,
    action: ModerationAction,
    note: string | null,
  ): Promise<void> {
    const result = await this.prisma.report.updateMany({
      where: { id, status: ReportStatus.OPEN },
      data: {
        status:
          action === ModerationAction.DISMISS ? ReportStatus.DISMISSED : ReportStatus.ACTIONED,
        action,
        resolutionNote: note,
        resolvedById: resolverId,
        resolvedAt: new Date(),
      },
    });
    if (result.count === 0) {
      throw new ConflictException('Este reporte ya fue resuelto');
    }
  }

  /** Otros reportes abiertos contra el mismo objetivo: se cierran con la misma decisión. */
  async closeSiblings(
    report: Report,
    resolverId: string,
    action: ModerationAction,
    note: string | null,
  ): Promise<Report[]> {
    const siblings = await this.prisma.report.findMany({
      where: {
        status: ReportStatus.OPEN,
        targetType: report.targetType,
        targetId: report.targetId,
        id: { not: report.id },
      },
    });
    const closed: Report[] = [];
    for (const sibling of siblings) {
      try {
        await this.close(sibling.id, resolverId, action, note);
        closed.push(sibling);
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
      }
    }
    return closed;
  }

  // ---------------------------------------------------------------------------------------------
  // Vista de staff
  // ---------------------------------------------------------------------------------------------

  /**
   * Arma las filas para el panel. `canSeeMessages` (solo ADMIN): sin él, la copia de un reporte
   * de chat se omite — el contenido de un chat privado nunca llega a SUPPORT.
   */
  async toAdminDtos(
    reports: Report[],
    viewerId: string,
    canSeeMessages: boolean,
    hiddenTargets: Set<string>,
  ): Promise<AdminReportDto[]> {
    if (reports.length === 0) return [];
    const [parties, open] = await Promise.all([
      this.usersService.getPublicViewsByIds(
        reports.flatMap((r) => [r.reporterId, r.targetOwnerId]),
        viewerId,
      ),
      this.countOpenOnTarget(
        reports.map((r) => ({ targetType: r.targetType, targetId: r.targetId })),
      ),
    ]);
    const party = (id: string): ReportPartyDto | null => {
      const view = parties.get(id);
      return view
        ? { id: view.id, username: view.username, name: view.name, avatarUrl: view.avatarUrl }
        : null;
    };
    return reports.map((r) => {
      const isMessage = r.targetType === ReportTargetType.MESSAGE;
      return {
        id: r.id,
        targetType: r.targetType,
        targetId: r.targetId,
        reason: r.reason,
        details: r.details,
        status: r.status,
        createdAt: r.createdAt,
        reporter: party(r.reporterId),
        owner: party(r.targetOwnerId),
        action: r.action,
        resolutionNote: r.resolutionNote,
        resolvedAt: r.resolvedAt,
        openReportsOnTarget: open.get(`${r.targetType}:${r.targetId}`) ?? 0,
        targetHidden: hiddenTargets.has(`${r.targetType}:${r.targetId}`),
        snapshot: isMessage && !canSeeMessages ? null : (r.snapshot as Record<string, unknown>),
      };
    });
  }
}
