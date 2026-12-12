import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma, SupportTicket, SupportTicketMessage, TicketStatus } from '@prisma/client';
import { CursorPage, DEFAULT_PAGE_LIMIT } from '../common/dto/cursor-pagination.dto';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.util';
import { DOMAIN_EVENTS, TicketClosedEvent, TicketRepliedEvent } from '../events/domain-events';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import {
  AdminTicketDetailDto,
  AdminTicketDto,
  CreateTicketDto,
  TicketDetailDto,
  TicketDto,
  TicketListQueryDto,
} from './dto/ticket.dto';

/** Tickets abiertos a la vez por usuario. */
export const MAX_OPEN_TICKETS = 3;
const PREVIEW_MAX = 120;

interface TicketCursor {
  c: string;
  id: string;
}

function isTicketCursor(value: unknown): value is TicketCursor {
  const cursor = value as TicketCursor | null;
  return typeof cursor?.c === 'string' && typeof cursor?.id === 'string';
}

function preview(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > PREVIEW_MAX ? `${flat.slice(0, PREVIEW_MAX - 1)}…` : flat;
}

type TicketWithLast = SupportTicket & { messages: SupportTicketMessage[] };

/**
 * Soporte (admin etapa 2): tickets del usuario y su atención por el staff. Los permisos del
 * staff (ADMIN/SUPPORT, reabrir solo ADMIN) los declaran los controladores de `moderation`;
 * aquí vive la regla de negocio y la propiedad (un usuario solo ve sus tickets).
 */
@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly usersService: UsersService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ---------------------------------------------------------------------------------------------
  // Usuario
  // ---------------------------------------------------------------------------------------------

  async create(userId: string, dto: CreateTicketDto): Promise<TicketDetailDto> {
    const open = await this.prisma.supportTicket.count({
      where: { userId, status: { not: TicketStatus.CLOSED } },
    });
    if (open >= MAX_OPEN_TICKETS) {
      throw new ConflictException(
        `Ya tienes ${MAX_OPEN_TICKETS} solicitudes abiertas; espera su respuesta o ciérralas`,
      );
    }
    const ticket = await this.prisma.supportTicket.create({
      data: {
        userId,
        subject: dto.subject.trim(),
        category: dto.category,
        messages: { create: { authorId: userId, isStaff: false, body: dto.body.trim() } },
      },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    return this.toDetail(ticket);
  }

  async listMine(userId: string, query: TicketListQueryDto): Promise<CursorPage<TicketDto>> {
    return this.page({ userId, ...(query.status ? { status: query.status } : {}) }, query, (t) =>
      this.toDto(t),
    );
  }

  async getMine(userId: string, id: string): Promise<TicketDetailDto> {
    return this.toDetail(await this.requireOwned(userId, id));
  }

  async replyAsUser(userId: string, id: string, body: string): Promise<TicketDetailDto> {
    const ticket = await this.requireOwned(userId, id);
    if (ticket.status === TicketStatus.CLOSED) {
      throw new ConflictException('La solicitud está cerrada');
    }
    await this.prisma.$transaction([
      this.prisma.supportTicketMessage.create({
        data: { ticketId: id, authorId: userId, isStaff: false, body: body.trim() },
      }),
      this.prisma.supportTicket.update({
        where: { id },
        data: { status: TicketStatus.OPEN, lastMessageAt: new Date() },
      }),
    ]);
    return this.getMine(userId, id);
  }

  async closeMine(userId: string, id: string): Promise<TicketDetailDto> {
    const ticket = await this.requireOwned(userId, id);
    if (ticket.status !== TicketStatus.CLOSED) {
      await this.prisma.supportTicket.update({
        where: { id },
        data: { status: TicketStatus.CLOSED, closedAt: new Date(), closedById: userId },
      });
    }
    return this.getMine(userId, id);
  }

  // ---------------------------------------------------------------------------------------------
  // Staff (ADMIN / SUPPORT)
  // ---------------------------------------------------------------------------------------------

  async listForStaff(
    viewerId: string,
    query: TicketListQueryDto,
  ): Promise<CursorPage<AdminTicketDto>> {
    const status = query.status;
    // Sin filtro, la bandeja muestra lo que necesita atención (abiertos), no el historial.
    const where: Prisma.SupportTicketWhereInput = status
      ? { status }
      : { status: TicketStatus.OPEN };
    const page = await this.page(where, query, async (t) => ({
      ...this.toDto(t),
      user: null,
    }));
    const tickets = await this.prisma.supportTicket.findMany({
      where: { id: { in: page.items.map((i) => i.id) } },
      select: { id: true, userId: true },
    });
    const owners = new Map(tickets.map((t) => [t.id, t.userId]));
    const users = await this.usersService.getPublicViewsByIds([...owners.values()], viewerId);
    return {
      nextCursor: page.nextCursor,
      items: page.items.map((item) => {
        const view = users.get(owners.get(item.id) ?? '');
        return {
          ...item,
          user: view
            ? { id: view.id, username: view.username, name: view.name, avatarUrl: view.avatarUrl }
            : null,
        };
      }),
    };
  }

  async getForStaff(viewerId: string, id: string): Promise<AdminTicketDetailDto> {
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!ticket) throw new NotFoundException('Solicitud no encontrada');
    const authorIds = ticket.messages.filter((m) => m.isStaff).map((m) => m.authorId);
    const views = await this.usersService.getPublicViewsByIds(
      [ticket.userId, ...authorIds],
      viewerId,
    );
    const user = views.get(ticket.userId);
    return {
      ...this.toDto(ticket),
      user: user
        ? { id: user.id, username: user.username, name: user.name, avatarUrl: user.avatarUrl }
        : null,
      messages: ticket.messages.map((m) => ({
        id: m.id,
        body: m.body,
        fromStaff: m.isStaff,
        createdAt: m.createdAt,
        authorUsername: m.isStaff ? (views.get(m.authorId)?.username ?? null) : null,
      })),
    };
  }

  /** Responde como staff: el ticket pasa a `ANSWERED` y el usuario recibe un aviso. */
  async replyAsStaff(
    viewerId: string,
    id: string,
    staffId: string,
    body: string,
  ): Promise<AdminTicketDetailDto> {
    const ticket = await this.requireAny(id);
    if (ticket.status === TicketStatus.CLOSED) {
      throw new ConflictException('La solicitud está cerrada');
    }
    const [message] = await this.prisma.$transaction([
      this.prisma.supportTicketMessage.create({
        data: { ticketId: id, authorId: staffId, isStaff: true, body: body.trim() },
      }),
      this.prisma.supportTicket.update({
        where: { id },
        data: { status: TicketStatus.ANSWERED, lastMessageAt: new Date() },
      }),
    ]);
    this.eventEmitter.emit(DOMAIN_EVENTS.TICKET_REPLIED, {
      ticketId: id,
      userId: ticket.userId,
      messageId: message.id,
      preview: message.body,
    } satisfies TicketRepliedEvent);
    return this.getForStaff(viewerId, id);
  }

  async closeAsStaff(viewerId: string, id: string, staffId: string): Promise<AdminTicketDetailDto> {
    const ticket = await this.requireAny(id);
    if (ticket.status === TicketStatus.CLOSED) {
      throw new ConflictException('La solicitud ya está cerrada');
    }
    await this.prisma.supportTicket.update({
      where: { id },
      data: { status: TicketStatus.CLOSED, closedAt: new Date(), closedById: staffId },
    });
    this.eventEmitter.emit(DOMAIN_EVENTS.TICKET_CLOSED, {
      ticketId: id,
      userId: ticket.userId,
    } satisfies TicketClosedEvent);
    return this.getForStaff(viewerId, id);
  }

  async reopen(viewerId: string, id: string): Promise<AdminTicketDetailDto> {
    const ticket = await this.requireAny(id);
    if (ticket.status !== TicketStatus.CLOSED) {
      throw new ConflictException('La solicitud no está cerrada');
    }
    await this.prisma.supportTicket.update({
      where: { id },
      data: {
        status: TicketStatus.OPEN,
        closedAt: null,
        closedById: null,
        lastMessageAt: new Date(),
      },
    });
    return this.getForStaff(viewerId, id);
  }

  // ---------------------------------------------------------------------------------------------

  private async requireOwned(userId: string, id: string): Promise<TicketWithLast> {
    const ticket = await this.prisma.supportTicket.findFirst({
      where: { id, userId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!ticket) throw new NotFoundException('Solicitud no encontrada');
    return ticket;
  }

  private async requireAny(id: string): Promise<SupportTicket> {
    const ticket = await this.prisma.supportTicket.findUnique({ where: { id } });
    if (!ticket) throw new NotFoundException('Solicitud no encontrada');
    return ticket;
  }

  private async page<T>(
    where: Prisma.SupportTicketWhereInput,
    query: { cursor?: string; limit?: number },
    map: (ticket: TicketWithLast) => T | Promise<T>,
  ): Promise<CursorPage<T>> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor, isTicketCursor) : null;
    const rows = await this.prisma.supportTicket.findMany({
      where: {
        AND: [
          where,
          cursor
            ? {
                OR: [
                  { lastMessageAt: { lt: new Date(cursor.c) } },
                  { lastMessageAt: new Date(cursor.c), id: { lt: cursor.id } },
                ],
              }
            : {},
        ],
      },
      include: { messages: { orderBy: { createdAt: 'desc' }, take: 1 } },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const last = slice[slice.length - 1];
    return {
      items: await Promise.all(slice.map(map)),
      nextCursor:
        hasMore && last ? encodeCursor({ c: last.lastMessageAt.toISOString(), id: last.id }) : null,
    };
  }

  private toDto(ticket: TicketWithLast): TicketDto {
    const last = ticket.messages[ticket.messages.length - 1];
    return {
      id: ticket.id,
      subject: ticket.subject,
      category: ticket.category,
      status: ticket.status,
      createdAt: ticket.createdAt,
      lastMessageAt: ticket.lastMessageAt,
      closedAt: ticket.closedAt,
      lastMessagePreview: last ? preview(last.body) : '',
    };
  }

  private toDetail(ticket: TicketWithLast): TicketDetailDto {
    return {
      ...this.toDto(ticket),
      messages: ticket.messages.map((m) => ({
        id: m.id,
        body: m.body,
        fromStaff: m.isStaff,
        createdAt: m.createdAt,
      })),
    };
  }
}
