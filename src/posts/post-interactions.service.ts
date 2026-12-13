import {
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Comment } from '@prisma/client';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  CursorPage,
  CursorPaginationDto,
  DEFAULT_PAGE_LIMIT,
} from '../common/dto/cursor-pagination.dto';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.util';
import {
  CommentCreatedEvent,
  CommentDeletedEvent,
  CommentUpdatedEvent,
  DOMAIN_EVENTS,
  PostLikedEvent,
  PostSavedEvent,
  PostUnlikedEvent,
  PostUnsavedEvent,
} from '../events/domain-events';
import { PrismaService } from '../prisma/prisma.service';
import { UserPublicView, UsersService } from '../users/users.service';
import { CommentDto } from './dto/comment.dto';
import { CreateCommentDto } from './dto/create-comment.dto';
import { LikeListItemDto, LikeListResponseDto, LikeStateDto } from './dto/like-response.dto';
import { SaveStateDto } from './dto/save-response.dto';
import { UpdateCommentDto } from './dto/update-comment.dto';
import { PostAccessRef, PostAccessService } from './post-access.service';

/** Lo mínimo del post que hace falta para validar visibilidad y armar los eventos. */
interface PostRef {
  id: string;
  authorId: string;
  tags: string[];
  hiddenAt: Date | null;
}

/** Lo que `posts` (el resto del módulo) necesita de aquí para `viewerHasLiked/.../commentCount`. */
export interface PostInteractionInfo {
  viewerHasLiked: boolean;
  viewerHasSaved: boolean;
  likeCount: number;
  commentCount: number;
}

export const EMPTY_POST_INTERACTION: PostInteractionInfo = {
  viewerHasLiked: false,
  viewerHasSaved: false,
  likeCount: 0,
  commentCount: 0,
};

/** Marca del cursor de likes/comentarios: última fecha e id consumidos (mismo criterio que `social`). */
interface ItemCursor {
  c: string;
  id: string;
}

function isItemCursor(value: unknown): value is ItemCursor {
  const cursor = value as ItemCursor | null;
  return typeof cursor?.c === 'string' && typeof cursor?.id === 'string';
}

/**
 * Likes, guardados y comentarios de un post (Fase 4). Vivió en `social` hasta que el ciclo de
 * tres módulos que generaba (`users` ↔ `social` ↔ `posts`) se deshizo devolviendo esta lógica a
 * `posts`, donde ya vive el resto del contenido — decisión del dueño, ver `docs/ARCHITECTURE.md`.
 *
 * `requirePost`/`requireVisiblePost` consultan la tabla `post` directo (es el propio dominio de
 * este módulo, ya no uno ajeno) y aplican la **misma** regla de visibilidad que
 * `PostsService.findOne` vía `UsersService.canViewContentOf` — un solo camino a esa regla, no
 * dos. `save`/`unsave` no arman el `Post` completo (eso vive en `PostsService.listSaved`, que sí
 * lo necesita); aquí solo cambia el estado de la fila `saved_posts`.
 */
@Injectable()
export class PostInteractionsService {
  constructor(
    private readonly prisma: PrismaService,
    // `forwardRef` por el ciclo `users` ↔ `posts` de la Fase 4.5 (el perfil cuenta
    // publicaciones): ver la nota de `PostsModule` y la desviación 5 de `ARCHITECTURE.md`.
    @Inject(forwardRef(() => UsersService)) private readonly usersService: UsersService,
    private readonly eventEmitter: EventEmitter2,
    private readonly access: PostAccessService,
  ) {}

  /** Una publicación en la papelera no existe para las interacciones (`404`). */
  private async requirePost(postId: string): Promise<PostRef & PostAccessRef> {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      select: {
        id: true,
        authorId: true,
        tags: true,
        visibility: true,
        deletedAt: true,
        hiddenAt: true,
      },
    });
    if (!post || post.deletedAt !== null) {
      throw new NotFoundException('Publicación no encontrada');
    }
    return post;
  }

  private async requireVisiblePost(postId: string, viewerId: string): Promise<PostRef> {
    const post = await this.requirePost(postId);
    // Oculta por moderación: para los demás es como si no existiera.
    if (post.hiddenAt && post.authorId !== viewerId) {
      throw new NotFoundException('Publicación no encontrada');
    }
    if (!(await this.usersService.canViewContentOf(post.authorId, viewerId))) {
      throw new ForbiddenException('Este perfil es privado');
    }
    // Privacidad de la nota (mismo camino que `PostsService.findOne`): sin acceso, como si no
    // existiera.
    if (!(await this.access.canViewPost(post, viewerId))) {
      throw new NotFoundException('Publicación no encontrada');
    }
    return post;
  }

  /**
   * `viewerHasLiked/viewerHasSaved/likeCount/commentCount` de varios posts a la vez — el resto
   * de `posts` la llama para armar `PostResponseDto`, en una sola pasada agregada por página
   * (mismo criterio que `UsersService.getPublicViewsByIds`), nunca consultando `likes`/
   * `saved_posts`/`comments` post por post.
   */
  async getInteractionInfoFor(
    postIds: string[],
    viewerId: string,
  ): Promise<Map<string, PostInteractionInfo>> {
    const ids = [...new Set(postIds)];
    const info = new Map<string, PostInteractionInfo>(
      ids.map((id) => [id, { ...EMPTY_POST_INTERACTION }]),
    );
    if (ids.length === 0) return info;

    const [likeCounts, commentCounts, viewerLikes, viewerSaves] = await Promise.all([
      this.prisma.like.groupBy({
        by: ['postId'],
        where: { postId: { in: ids } },
        _count: { _all: true },
      }),
      this.prisma.comment.groupBy({
        by: ['postId'],
        where: { postId: { in: ids }, hiddenAt: null },
        _count: { _all: true },
      }),
      this.prisma.like.findMany({
        where: { postId: { in: ids }, userId: viewerId },
        select: { postId: true },
      }),
      this.prisma.savedPost.findMany({
        where: { postId: { in: ids }, userId: viewerId },
        select: { postId: true },
      }),
    ]);

    for (const row of likeCounts) {
      const entry = info.get(row.postId);
      if (entry) entry.likeCount = row._count._all;
    }
    for (const row of commentCounts) {
      const entry = info.get(row.postId);
      if (entry) entry.commentCount = row._count._all;
    }
    for (const row of viewerLikes) {
      const entry = info.get(row.postId);
      if (entry) entry.viewerHasLiked = true;
    }
    for (const row of viewerSaves) {
      const entry = info.get(row.postId);
      if (entry) entry.viewerHasSaved = true;
    }
    return info;
  }

  /** Da like. Idempotente: repetir no duplica la fila ni vuelve a emitir `post.liked`. */
  async like(postId: string, userId: string): Promise<LikeStateDto> {
    const post = await this.requireVisiblePost(postId, userId);
    const existing = await this.prisma.like.findUnique({
      where: { postId_userId: { postId, userId } },
    });
    if (existing) {
      return { liked: true };
    }
    await this.prisma.like.create({ data: { postId, userId } });
    this.eventEmitter.emit(DOMAIN_EVENTS.POST_LIKED, {
      postId,
      postAuthorId: post.authorId,
      userId,
      tags: post.tags,
    } satisfies PostLikedEvent);
    return { liked: true };
  }

  /** Quita el like. Idempotente: quitarlo si no existía no es un error ni reemite el evento. */
  async unlike(postId: string, userId: string): Promise<LikeStateDto> {
    const post = await this.requireVisiblePost(postId, userId);
    const deleted = await this.prisma.like.deleteMany({ where: { postId, userId } });
    if (deleted.count > 0) {
      this.eventEmitter.emit(DOMAIN_EVENTS.POST_UNLIKED, {
        postId,
        postAuthorId: post.authorId,
        userId,
        tags: post.tags,
      } satisfies PostUnlikedEvent);
    }
    return { liked: false };
  }

  /** Quiénes dieron like a un post — **solo** el autor puede verlo. */
  async listLikes(
    postId: string,
    viewerId: string,
    query: CursorPaginationDto,
  ): Promise<LikeListResponseDto> {
    const post = await this.requirePost(postId);
    if (post.authorId !== viewerId) {
      throw new ForbiddenException('Solo el autor puede ver quién dio like');
    }

    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor, isItemCursor) : null;
    const [total, rows] = await Promise.all([
      this.prisma.like.count({ where: { postId } }),
      this.prisma.like.findMany({
        where: {
          postId,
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
      }),
    ]);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const views = await this.usersService.getPublicViewsByIds(
      page.map((row) => row.userId),
      viewerId,
    );

    return {
      total,
      items: page.flatMap((row): LikeListItemDto[] => {
        const user = views.get(row.userId);
        return user ? [{ user, likedAt: row.createdAt }] : [];
      }),
      nextCursor:
        hasMore && last ? encodeCursor({ c: last.createdAt.toISOString(), id: last.id }) : null,
    };
  }

  /** Guarda el post. Idempotente: repetir no duplica ni vuelve a emitir `post.saved`. */
  async save(postId: string, userId: string): Promise<SaveStateDto> {
    const post = await this.requireVisiblePost(postId, userId);
    const existing = await this.prisma.savedPost.findUnique({
      where: { postId_userId: { postId, userId } },
    });
    if (existing) {
      return { saved: true };
    }
    await this.prisma.savedPost.create({ data: { postId, userId } });
    this.eventEmitter.emit(DOMAIN_EVENTS.POST_SAVED, {
      postId,
      postAuthorId: post.authorId,
      userId,
      tags: post.tags,
    } satisfies PostSavedEvent);
    return { saved: true };
  }

  /** Quita de guardados. Idempotente: emite `post.unsaved` solo si la fila existía. */
  async unsave(postId: string, userId: string): Promise<SaveStateDto> {
    const post = await this.requireVisiblePost(postId, userId);
    const deleted = await this.prisma.savedPost.deleteMany({ where: { postId, userId } });
    if (deleted.count > 0) {
      this.eventEmitter.emit(DOMAIN_EVENTS.POST_UNSAVED, {
        postId,
        postAuthorId: post.authorId,
        userId,
        tags: post.tags,
      } satisfies PostUnsavedEvent);
    }
    return { saved: false };
  }

  /**
   * Comenta. Si `parentId` apunta a una respuesta (no a un raíz), el comentario nuevo cuelga
   * del `parentId` de esa respuesta — el mismo raíz — para que la profundidad nunca pase de un
   * nivel (decisión #12 de `PRODUCT.md`).
   */
  async createComment(
    postId: string,
    authorId: string,
    dto: CreateCommentDto,
  ): Promise<CommentDto> {
    const post = await this.requireVisiblePost(postId, authorId);

    let parentId: string | null = null;
    let parentCommentAuthorId: string | null = null;
    if (dto.parentId) {
      const parent = await this.prisma.comment.findUnique({ where: { id: dto.parentId } });
      if (!parent || parent.postId !== postId || parent.hiddenAt) {
        throw new NotFoundException('Comentario padre no encontrado');
      }
      parentId = parent.parentId ?? parent.id;
      // El aviso de respuesta va a quien escribió el comentario al que se contesta (no al raíz).
      parentCommentAuthorId = parent.authorId;
    }

    const comment = await this.prisma.comment.create({
      data: { postId, authorId, body: dto.body, parentId },
    });

    this.eventEmitter.emit(DOMAIN_EVENTS.COMMENT_CREATED, {
      commentId: comment.id,
      postId,
      postAuthorId: post.authorId,
      authorId,
      parentCommentAuthorId,
      body: comment.body,
      tags: post.tags,
    } satisfies CommentCreatedEvent);

    const authors = await this.usersService.getPublicViewsByIds([authorId], authorId);
    return this.buildCommentView(comment, authors, new Map());
  }

  /** Comentarios raíz de un post (`parentId: null`), los más viejos primero. */
  async listRootComments(
    postId: string,
    viewerId: string,
    query: CursorPaginationDto,
  ): Promise<CursorPage<CommentDto>> {
    await this.requireVisiblePost(postId, viewerId);
    const { page, nextCursor } = await this.pageOfComments(
      { postId, parentId: null },
      query,
      viewerId,
    );

    const [authors, replyCounts] = await Promise.all([
      this.usersService.getPublicViewsByIds(
        page.map((comment) => comment.authorId),
        viewerId,
      ),
      this.replyCountsFor(page.map((comment) => comment.id)),
    ]);

    return {
      items: page.map((comment) => this.buildCommentView(comment, authors, replyCounts)),
      nextCursor,
    };
  }

  /** Respuestas de un comentario raíz. `404` si `:id` no existe o no es un raíz. */
  async listReplies(
    rootId: string,
    viewerId: string,
    query: CursorPaginationDto,
  ): Promise<CursorPage<CommentDto>> {
    const root = await this.prisma.comment.findUnique({ where: { id: rootId } });
    if (!root) {
      throw new NotFoundException('Comentario no encontrado');
    }
    await this.requireVisiblePost(root.postId, viewerId);
    if (root.parentId !== null) {
      throw new NotFoundException('Comentario no encontrado');
    }

    if (root.hiddenAt && root.authorId !== viewerId) {
      throw new NotFoundException('Comentario no encontrado');
    }
    const { page, nextCursor } = await this.pageOfComments({ parentId: rootId }, query, viewerId);
    const authors = await this.usersService.getPublicViewsByIds(
      page.map((comment) => comment.authorId),
      viewerId,
    );
    // Las respuestas nunca llevan `replyCount` (solo se incluye en los raíz).
    return {
      items: page.map((comment) => this.buildCommentView(comment, authors, new Map())),
      nextCursor,
    };
  }

  /** Edita el cuerpo de un comentario propio. */
  async updateComment(
    commentId: string,
    authorId: string,
    dto: UpdateCommentDto,
  ): Promise<CommentDto> {
    await this.requireOwnedComment(commentId, authorId, 'editar');
    const updated = await this.prisma.comment.update({
      where: { id: commentId },
      data: { body: dto.body },
    });
    this.eventEmitter.emit(DOMAIN_EVENTS.COMMENT_UPDATED, {
      commentId,
      body: updated.body,
    } satisfies CommentUpdatedEvent);

    const authors = await this.usersService.getPublicViewsByIds([authorId], authorId);
    const replyCounts =
      updated.parentId === null
        ? await this.replyCountsFor([updated.id])
        : new Map<string, number>();
    return this.buildCommentView(updated, authors, replyCounts);
  }

  /** Borra un comentario propio. Si es raíz, sus respuestas caen en cascada (`onDelete: Cascade`). */
  async removeComment(commentId: string, authorId: string): Promise<void> {
    await this.requireOwnedComment(commentId, authorId, 'borrar');
    // Las respuestas caen por cascada: sus avisos también deben irse.
    const replies = await this.prisma.comment.findMany({
      where: { parentId: commentId },
      select: { id: true },
    });
    await this.prisma.comment.delete({ where: { id: commentId } });
    this.eventEmitter.emit(DOMAIN_EVENTS.COMMENT_DELETED, {
      commentIds: [commentId, ...replies.map((reply) => reply.id)],
    } satisfies CommentDeletedEvent);
  }

  /** Carga el comentario, valida que el post siga siendo visible y que el viewer sea el autor. */
  private async requireOwnedComment(
    commentId: string,
    authorId: string,
    action: 'editar' | 'borrar',
  ): Promise<Comment> {
    const comment = await this.prisma.comment.findUnique({ where: { id: commentId } });
    if (!comment) {
      throw new NotFoundException('Comentario no encontrado');
    }
    await this.requireVisiblePost(comment.postId, authorId);
    if (comment.authorId !== authorId) {
      throw new ForbiddenException(`Solo puedes ${action} tus propios comentarios`);
    }
    return comment;
  }

  private async pageOfComments(
    where: { postId: string; parentId: null } | { parentId: string },
    query: CursorPaginationDto,
    viewerId: string,
  ): Promise<{ page: Comment[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor, isItemCursor) : null;
    const rows = await this.prisma.comment.findMany({
      where: {
        ...where,
        // Un comentario oculto por moderación solo lo ve su autor.
        AND: [{ OR: [{ hiddenAt: null }, { authorId: viewerId }] }],
        ...(cursor
          ? {
              OR: [
                { createdAt: { gt: new Date(cursor.c) } },
                { createdAt: new Date(cursor.c), id: { gt: cursor.id } },
              ],
            }
          : {}),
      },
      // Comentarios: los más viejos primero (conversación en orden de llegada), a diferencia
      // de likes/guardados/follows, que muestran lo más reciente arriba.
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return {
      page,
      nextCursor:
        hasMore && last ? encodeCursor({ c: last.createdAt.toISOString(), id: last.id }) : null,
    };
  }

  /** Cuántas respuestas tiene cada raíz de `rootIds`, en una sola consulta agregada. */
  private async replyCountsFor(rootIds: string[]): Promise<Map<string, number>> {
    if (rootIds.length === 0) return new Map();
    const rows = await this.prisma.comment.groupBy({
      by: ['parentId'],
      where: { parentId: { in: rootIds }, hiddenAt: null },
      _count: { _all: true },
    });
    return new Map(
      rows.flatMap((row) => (row.parentId ? [[row.parentId, row._count._all] as const] : [])),
    );
  }

  private buildCommentView(
    comment: Comment,
    authors: Map<string, UserPublicView>,
    replyCounts: Map<string, number>,
  ): CommentDto {
    const author = authors.get(comment.authorId);
    if (!author) {
      throw new NotFoundException('Autor no encontrado');
    }
    const isRoot = comment.parentId === null;
    return {
      id: comment.id,
      author,
      body: comment.body,
      parentId: comment.parentId,
      createdAt: comment.createdAt,
      ...(isRoot ? { replyCount: replyCounts.get(comment.id) ?? 0 } : {}),
      ...(comment.hiddenAt ? { hidden: true } : {}),
    };
  }

  // -------------------------------------------------------------------------------------------
  // Moderación (admin etapa 2)
  // -------------------------------------------------------------------------------------------

  /** Comentario reportable: existe, no está oculto y el reportero puede ver su post. */
  async getReportableComment(
    commentId: string,
    reporterId: string,
  ): Promise<{ authorId: string; postId: string; body: string }> {
    const comment = await this.prisma.comment.findUnique({ where: { id: commentId } });
    if (!comment || comment.hiddenAt) throw new NotFoundException('Comentario no encontrado');
    await this.requireVisiblePost(comment.postId, reporterId);
    return { authorId: comment.authorId, postId: comment.postId, body: comment.body };
  }

  /** Datos mínimos de un comentario para moderar (existe aunque esté oculto). */
  async findCommentModerationRef(commentId: string): Promise<{
    id: string;
    postId: string;
    authorId: string;
    body: string;
    hiddenAt: Date | null;
  } | null> {
    return this.prisma.comment.findUnique({
      where: { id: commentId },
      select: { id: true, postId: true, authorId: true, body: true, hiddenAt: true },
    });
  }

  /** Oculta (`reason`) o muestra (`null`) un comentario; sus respuestas quedan con él. */
  async setCommentHidden(commentId: string, reason: string | null): Promise<void> {
    await this.prisma.comment.update({
      where: { id: commentId },
      data:
        reason === null
          ? { hiddenAt: null, hiddenReason: null }
          : { hiddenAt: new Date(), hiddenReason: reason },
    });
    if (reason !== null) {
      // El texto oculto no debe sobrevivir en Actividad: se borran los avisos del comentario
      // y de sus respuestas (que se ocultan junto con la raíz).
      const replies = await this.prisma.comment.findMany({
        where: { parentId: commentId },
        select: { id: true },
      });
      this.eventEmitter.emit(DOMAIN_EVENTS.COMMENT_DELETED, {
        commentIds: [commentId, ...replies.map((reply) => reply.id)],
      } satisfies CommentDeletedEvent);
    }
  }
}
