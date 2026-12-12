import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { NotificationItem, NotificationType, Prisma } from '@prisma/client';
import {
  CursorPage,
  CursorPaginationDto,
  DEFAULT_PAGE_LIMIT,
} from '../common/dto/cursor-pagination.dto';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.util';
import { PrismaService } from '../prisma/prisma.service';
import { SYSTEM_ACTOR_ID, SYSTEM_NOTIFICATION_TYPES } from './system-notifications';
import { NotificationHydrator } from './adapters/notification-hydrator';
import { NOTIFICATION_CHANNELS, NotificationChannel } from './channels/notification-channel';
import { MarkAllReadDto, MarkReadDto, NotificationDto } from './dto/notification.dto';

export const PREVIEW_MAX_LENGTH = 140;
export { SYSTEM_ACTOR_ID, SYSTEM_NOTIFICATION_TYPES };
/** Lecturas máximas por página al rellenar los huecos que deja el filtro de privacidad. */
const MAX_FILL_ATTEMPTS = 5;

export interface CreateNotificationInput {
  recipientId: string;
  actorId: string;
  type: NotificationType;
  /** Identifica el hecho (no la fila): repetirlo no crea otro aviso. */
  dedupeKey: string;
  postId?: string;
  commentId?: string;
  /** Reporte o ticket al que se refiere un aviso de sistema. */
  refId?: string;
  preview?: string;
}

interface NotificationCursor {
  c: string;
  id: string;
}

function isNotificationCursor(value: unknown): value is NotificationCursor {
  const cursor = value as NotificationCursor | null;
  return typeof cursor?.c === 'string' && typeof cursor?.id === 'string';
}

/** Recorta el texto de un comentario para el aviso (sin cortar a media palabra de forma fea). */
export function toPreview(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > PREVIEW_MAX_LENGTH ? `${flat.slice(0, PREVIEW_MAX_LENGTH - 1)}…` : flat;
}

/**
 * Centro de actividad. Sus tablas no tienen FKs hacia otros dominios (módulo extraíble): las
 * escrituras llegan por eventos (`NotificationsListener`) y la lectura hidrata por servicios
 * públicos a través de `NotificationHydrator`.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hydrator: NotificationHydrator,
    @Optional()
    @Inject(NOTIFICATION_CHANNELS)
    private readonly channels: NotificationChannel[] = [],
  ) {}

  /**
   * Crea el aviso. No se notifica a uno mismo, y un hecho repetido (mismo `dedupeKey` para el
   * mismo destinatario) es un no-op gracias al índice único: idempotente ante reintentos.
   */
  async create(input: CreateNotificationInput): Promise<NotificationItem | null> {
    if (input.recipientId === input.actorId) return null;
    let created: NotificationItem;
    try {
      created = await this.prisma.notificationItem.create({
        data: {
          recipientId: input.recipientId,
          actorId: input.actorId,
          type: input.type,
          dedupeKey: input.dedupeKey,
          postId: input.postId ?? null,
          commentId: input.commentId ?? null,
          refId: input.refId ?? null,
          preview: input.preview ?? null,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return null;
      }
      throw error;
    }
    await this.deliver(created);
    return created;
  }

  private async deliver(item: NotificationItem): Promise<void> {
    for (const channel of this.channels ?? []) {
      try {
        await channel.deliver({
          id: item.id,
          recipientId: item.recipientId,
          actorId: item.actorId,
          type: item.type,
          postId: item.postId,
          createdAt: item.createdAt,
        });
      } catch (error) {
        this.logger.warn(`Canal de notificaciones falló: ${(error as Error).message}`);
      }
    }
  }

  /** Borra el aviso de un hecho que se deshizo (quitar like). */
  async removeByDedupeKey(recipientId: string, dedupeKey: string): Promise<void> {
    await this.prisma.notificationItem.deleteMany({ where: { recipientId, dedupeKey } });
  }

  /** Dejar de seguir: se van el aviso de follow del seguido y el de "ahora se siguen" del seguidor. */
  async removeFollowNotifications(followerId: string, followedId: string): Promise<void> {
    await this.prisma.notificationItem.deleteMany({
      where: {
        OR: [
          {
            recipientId: followedId,
            actorId: followerId,
            type: {
              in: [NotificationType.FOLLOW, NotificationType.FOLLOW_BACK, NotificationType.MUTUAL],
            },
          },
          { recipientId: followerId, actorId: followedId, type: NotificationType.MUTUAL },
        ],
      },
    });
  }

  async removeByComments(commentIds: string[]): Promise<void> {
    if (commentIds.length === 0) return;
    await this.prisma.notificationItem.deleteMany({ where: { commentId: { in: commentIds } } });
  }

  /** El autor editó el comentario: el aviso no debe seguir mostrando el texto anterior. */
  async updatePreview(commentId: string, body: string): Promise<void> {
    await this.prisma.notificationItem.updateMany({
      where: { commentId },
      data: { preview: toPreview(body) },
    });
  }

  /** Borra los avisos que recibió y los que causó una cuenta borrada (sin FK a propósito). */
  async removeByUser(userId: string): Promise<void> {
    await this.prisma.notificationItem.deleteMany({
      where: { OR: [{ recipientId: userId }, { actorId: userId }] },
    });
  }

  async removeByPost(postId: string): Promise<void> {
    await this.prisma.notificationItem.deleteMany({ where: { postId } });
  }

  /**
   * Avisos del usuario, más recientes primero. La página se arma con filas crudas (el cursor
   * avanza por ellas) y luego se hidrata: los avisos de actores suspendidos o contenido que ya no
   * puede ver se omiten y se lee más hasta llenar `limit` (máx. 5 lecturas); si aun así queda
   * corta con `nextCursor`, el cliente sigue paginando.
   */
  async list(
    recipientId: string,
    query: CursorPaginationDto,
  ): Promise<CursorPage<NotificationDto>> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    let cursor = query.cursor ? decodeCursor(query.cursor, isNotificationCursor) : null;
    const items: NotificationDto[] = [];
    let nextCursor: string | null = null;

    // El hidratador puede descartar filas (actor suspendido, contenido no visible): se sigue
    // leyendo hasta llenar la página o agotar los avisos, con tope para no recorrer todo.
    for (let attempt = 0; attempt < MAX_FILL_ATTEMPTS; attempt++) {
      const want = limit - items.length;
      const rows = await this.prisma.notificationItem.findMany({
        where: {
          recipientId,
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
        take: want + 1,
      });

      const hasMore = rows.length > want;
      const page = hasMore ? rows.slice(0, want) : rows;
      items.push(...(await this.hydrator.hydrate(recipientId, page)));
      const last = page[page.length - 1];
      nextCursor =
        hasMore && last ? encodeCursor({ c: last.createdAt.toISOString(), id: last.id }) : null;
      if (!nextCursor || items.length >= limit) break;
      cursor = { c: last.createdAt.toISOString(), id: last.id };
    }
    return { items, nextCursor };
  }

  /**
   * No leídas. Cuenta filas crudas: en el caso raro de un actor suspendido puede exceder lo que
   * muestra la lista hasta que se abra la pantalla (que las marca todas como leídas).
   */
  async unreadCount(recipientId: string): Promise<number> {
    return this.prisma.notificationItem.count({ where: { recipientId, readAt: null } });
  }

  async markAllRead(recipientId: string): Promise<MarkAllReadDto> {
    const result = await this.prisma.notificationItem.updateMany({
      where: { recipientId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }

  /** Marca una como leída. Idempotente; `404` si no existe o es de otro usuario. */
  async markRead(recipientId: string, id: string): Promise<MarkReadDto> {
    const item = await this.prisma.notificationItem.findFirst({ where: { id, recipientId } });
    if (!item) throw new NotFoundException('Notificación no encontrada');
    if (item.readAt) return { id, readAt: item.readAt };
    const readAt = new Date();
    await this.prisma.notificationItem.updateMany({
      where: { id, recipientId, readAt: null },
      data: { readAt },
    });
    return { id, readAt };
  }
}
