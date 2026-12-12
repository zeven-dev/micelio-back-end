import { Injectable } from '@nestjs/common';
import { FileType, NotificationItem, PostKind } from '@prisma/client';
import { PostResponseDto } from '../../posts/dto/post-response.dto';
import { PostsService } from '../../posts/posts.service';
import { UsersService } from '../../users/users.service';
import { NotificationDto, NotificationPostDto } from '../dto/notification.dto';
import { SYSTEM_NOTIFICATION_TYPES } from '../system-notifications';

/**
 * **Única costura de `notifications` con otros dominios** (ver `docs/ARCHITECTURE.md` y
 * `src/notifications/AGENTS.md`): convierte filas "en frío" (solo ids) en lo que ve el cliente,
 * y es el **único lugar** donde se decide qué avisos se ocultan al leer:
 *
 * - actor suspendido (vigente) o baneado → el aviso no se muestra (no se borra: si la
 *   suspensión vence, vuelve);
 * - actor/post borrado → se descarta;
 * - contenido que el destinatario ya no puede ver (perfil privado sin follow mutuo, autor del
 *   post suspendido) → se descarta. Cuando exista "contenido oculto" (admin etapa 2), se filtra
 *   aquí también.
 *
 * Al extraer el módulo a microservicio esta clase se sustituye por llamadas HTTP a la API de
 * usuarios/publicaciones; nada más del módulo cambia.
 */
@Injectable()
export class NotificationHydrator {
  constructor(
    private readonly usersService: UsersService,
    private readonly postsService: PostsService,
  ) {}

  async hydrate(recipientId: string, rows: NotificationItem[]): Promise<NotificationDto[]> {
    if (rows.length === 0) return [];

    const postIds = rows.flatMap((row) => (row.postId ? [row.postId] : []));
    const [activeActors, posts] = await Promise.all([
      this.usersService.filterActiveUserIds(rows.map((row) => row.actorId)),
      this.postsService.findManyByIdsForViewer(postIds, recipientId),
    ]);

    const visiblePosts = await this.visiblePosts(recipientId, [...posts.values()]);
    const actors = await this.usersService.getPublicViewsByIds([...activeActors], recipientId);

    return rows.flatMap((row): NotificationDto[] => {
      const isSystem = SYSTEM_NOTIFICATION_TYPES.includes(row.type);
      const actor = isSystem ? null : (actors.get(row.actorId) ?? null);
      if (!isSystem && !actor) return [];
      let post: NotificationPostDto | null = null;
      if (row.postId) {
        const found = visiblePosts.get(row.postId);
        // En avisos de sistema el post puede haber desaparecido: el aviso sigue sin él.
        if (!found && !isSystem) return [];
        post = found ? toNotificationPost(found) : null;
      }
      return [
        {
          id: row.id,
          type: row.type,
          createdAt: row.createdAt,
          readAt: row.readAt,
          actor,
          post,
          refId: row.refId,
          commentPreview: row.preview,
        },
      ];
    });
  }

  /** Posts que el destinatario puede ver y cuyo autor sigue en pie. */
  private async visiblePosts(
    recipientId: string,
    posts: PostResponseDto[],
  ): Promise<Map<string, PostResponseDto>> {
    const authorIds = [...new Set(posts.map((post) => post.author.id))];
    const activeAuthors = await this.usersService.filterActiveUserIds(authorIds);
    const canView = new Map<string, boolean>(
      await Promise.all(
        authorIds.map(
          async (id) =>
            [
              id,
              activeAuthors.has(id) && (await this.usersService.canViewContentOf(id, recipientId)),
            ] as const,
        ),
      ),
    );
    return new Map(posts.filter((post) => canView.get(post.author.id)).map((p) => [p.id, p]));
  }
}

function toNotificationPost(post: PostResponseDto): NotificationPostDto {
  const isNote = post.kind === PostKind.NOTE;
  const image = post.media?.find((media) => media.type === FileType.IMAGE);
  return {
    id: post.id,
    kind: post.kind,
    thumbnailUrl: isNote ? (post.cover?.url ?? null) : (image?.url ?? null),
    title: isNote ? (post.title ?? null) : null,
  };
}
