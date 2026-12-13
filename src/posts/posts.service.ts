import {
  BadRequestException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  Post,
  PostBlock,
  PostBlockType,
  PostKind,
  PostMedia,
  PostVisibility,
  Prisma,
} from '@prisma/client';
import {
  CursorPage,
  CursorPaginationDto,
  DEFAULT_PAGE_LIMIT,
} from '../common/dto/cursor-pagination.dto';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.util';
import { DOMAIN_EVENTS, PostCreatedEvent, PostDeletedEvent } from '../events/domain-events';
import { FilesService, LibraryAssetRef } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  MAX_BOOST_MS,
  RANK_BATCH_SIZE,
  RANK_SCAN_HARD_LIMIT,
  RANK_SCAN_LIMIT,
} from '../ranking/ranking.constants';
import { computeRankAt, EngagementCounts, RankStream } from '../ranking/rank.util';
import { RankingService } from '../ranking/ranking.service';
import { SocialService } from '../social/social.service';
import { STORAGE_SERVICE, StorageService } from '../storage/storage.service';
import { CreateNoteDto, NoteBlockInputDto } from './dto/create-note.dto';
import { CreatePostDto, PostMediaInputDto } from './dto/create-post.dto';
import {
  PostBlockResponseDto,
  PostImageResponseDto,
  PostMediaResponseDto,
  PostResponseDto,
  ReorderResponseDto,
} from './dto/post-response.dto';
import { ReorderPostsDto } from './dto/reorder-posts.dto';
import { SavedPostItemDto } from './dto/save-response.dto';
import { PostAccessService } from './post-access.service';
import { UpdateNoteDto } from './dto/update-note.dto';
import { UpdatePostDto } from './dto/update-post.dto';
import {
  EMPTY_POST_INTERACTION,
  PostInteractionInfo,
  PostInteractionsService,
} from './post-interactions.service';
import { UserPublicView, UsersService } from '../users/users.service';
import { assertBlocksAreValid, deriveExcerpt, noteTextForTags } from './utils/note-blocks.util';
import { buildTags, normalizeTag } from './utils/tags.util';

type PostWithRelations = Post & { media: PostMedia[]; blocks: PostBlock[] };

/** `include` compartido por toda consulta que arma un `Post`: siempre trae medios y bloques, ya
 * que una fila puede ser `MEDIA` (solo usa `media`) o `NOTE` (solo usa `blocks`) — nunca las dos.
 */
const POST_INCLUDE = {
  media: { orderBy: { order: 'asc' as const } },
  blocks: { orderBy: { position: 'asc' as const } },
};

/** Una entrada de la papelera tal como la necesita el módulo `trash`. */
export interface TrashedPostRef {
  id: string;
  kind: PostKind;
  title: string | null;
  thumbnailUrl: string | null;
  deletedAt: Date;
}

/** Un candidato del home con su clave de orden ya calculada para este viewer. */
interface RankedPost {
  post: ScanPost;
  rankAt: Date;
}

/** Lo mínimo que el escaneo del feed lee de cada post; el `Post` completo se carga solo para la página. */
const SCAN_SELECT = { id: true, createdAt: true, authorId: true, tags: true } as const;
type ScanPost = Pick<Post, 'id' | 'createdAt' | 'authorId' | 'tags'>;

/** Resultado de un recolector: ítems ordenados, si cortó por el tope y la última fila escaneada. */
interface RankedCollection {
  items: RankedPost[];
  capped: boolean;
  lastScanned: ScanPost | null;
}

/** Calcula el `rankAt` de un lote de posts (afinidad, etiquetas y popularidad por lote). */
type RankScorer = (posts: ScanPost[]) => Promise<RankedPost[]>;

/** Una de cada 5 posiciones del home viene del stream de descubrimiento. */
const DISCOVERY_EVERY = 5;

/**
 * Cursor del home: la última entrada consumida de cada stream, `[rankAtISO, id]`.
 * `null` = ese stream aún no ha entregado nada y arranca desde el principio.
 */
interface HomeCursor {
  s: [string, string] | null;
  d: [string, string] | null;
}

function isHomeMark(value: unknown): value is [string, string] | null {
  return (
    value === null ||
    (Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      typeof value[1] === 'string')
  );
}

function isHomeCursor(value: unknown): value is HomeCursor {
  const cursor = value as HomeCursor | null;
  return (
    cursor !== null && typeof cursor === 'object' && isHomeMark(cursor.s) && isHomeMark(cursor.d)
  );
}

/** Marca del cursor del feed propio: última posición e id consumidos. */
interface FeedCursor {
  p: number;
  id: string;
}

function isFeedCursor(value: unknown): value is FeedCursor {
  const cursor = value as FeedCursor | null;
  return typeof cursor?.p === 'number' && typeof cursor?.id === 'string';
}

/** Marca del cursor de `GET /api/me/saved`: última fecha e id consumidos. */
interface SavedCursor {
  c: string;
  id: string;
}

function isSavedCursor(value: unknown): value is SavedCursor {
  const cursor = value as SavedCursor | null;
  return typeof cursor?.c === 'string' && typeof cursor?.id === 'string';
}

@Injectable()
export class PostsService {
  private readonly logger = new Logger(PostsService.name);

  constructor(
    private readonly prisma: PrismaService,
    // Ciclo real con `users` desde la Fase 4.5 (el perfil cuenta publicaciones, los posts
    // embeben a su autor): ver la nota de `PostsModule` y la desviación 5 de `ARCHITECTURE.md`.
    @Inject(forwardRef(() => UsersService)) private readonly usersService: UsersService,
    // Grafo del home (seguidos, favoritos, mutuos): dependencia de una sola dirección desde el
    // refactor que deshizo el ciclo de tres módulos de la Fase 4 — `social` ya no depende de
    // `posts` en absoluto, así que este borde no necesita `forwardRef`.
    private readonly socialService: SocialService,
    // Likes, guardados y comentarios de un post: mismo módulo, sin ciclo (`PostInteractionsService`
    // no depende de `PostsService`).
    private readonly postInteractions: PostInteractionsService,
    private readonly access: PostAccessService,
    private readonly filesService: FilesService,
    private readonly configService: ConfigService,
    @Inject(STORAGE_SERVICE) private readonly storageService: StorageService,
    private readonly eventEmitter: EventEmitter2,
    // Solo lectura de afinidades (`ranking` no importa `posts`: sin ciclo).
    private readonly ranking: RankingService,
  ) {}

  /**
   * Publica. La publicación nueva entra **primera** (`position: 0`) y las demás bajan un
   * puesto: es el orden que el autor espera ver, y sigue siendo suyo — puede reordenarlo
   * cuando quiera con `PATCH /api/posts/reorder`.
   */
  async create(authorId: string, dto: CreatePostDto): Promise<PostResponseDto> {
    const tags = buildTags(dto.tags, dto.description);
    await this.assertMediaIsUsable(dto.media, authorId);

    const post = await this.prisma.$transaction(async (tx) => {
      // El contador de posición es propio de `MEDIA`: las notas no reordenan este feed (ver
      // "Notas — Fase 4.6" en `docs/API-CONTRACTS.md`), así que no deben desplazarse entre sí.
      await tx.post.updateMany({
        where: { authorId, kind: PostKind.MEDIA },
        data: { position: { increment: 1 } },
      });
      return tx.post.create({
        data: {
          authorId,
          kind: PostKind.MEDIA,
          description: dto.description ?? null,
          tags,
          position: 0,
          media: { create: toMediaRows(dto.media) },
        },
        include: POST_INCLUDE,
      });
    });

    this.eventEmitter.emit(DOMAIN_EVENTS.POST_CREATED, {
      postId: post.id,
      authorId,
      tags,
    } satisfies PostCreatedEvent);

    return this.toResponse(post, authorId);
  }

  /**
   * Crea una nota (Fase 4.6): un `Post` con `kind: NOTE`. No participa del contador de
   * `position` de `MEDIA` — se lista por `createdAt` (ver `findNotesByUsername`).
   */
  async createNote(authorId: string, dto: CreateNoteDto): Promise<PostResponseDto> {
    assertBlocksAreValid(dto.blocks);
    await this.assertNoteAssetsAreUsable(dto.coverFileAssetId, dto.blocks, authorId);
    const tags = buildTags(dto.tags, noteTextForTags(dto.title, dto.blocks));
    const visibility = dto.visibility ?? PostVisibility.PUBLIC;
    const audienceIds = await this.resolveAudience(authorId, visibility, dto.audienceUserIds);

    const post = await this.prisma.post.create({
      data: {
        authorId,
        kind: PostKind.NOTE,
        title: dto.title,
        tags,
        position: 0,
        visibility,
        coverFileAssetId: dto.coverFileAssetId ?? null,
        blocks: { create: toBlockRows(dto.blocks) },
        ...(audienceIds.length > 0
          ? { audience: { create: audienceIds.map((userId) => ({ userId })) } }
          : {}),
      },
      include: POST_INCLUDE,
    });

    this.eventEmitter.emit(DOMAIN_EVENTS.POST_CREATED, {
      postId: post.id,
      authorId,
      tags,
    } satisfies PostCreatedEvent);

    return this.toResponse(post, authorId);
  }

  async findOne(id: string, viewerId: string): Promise<PostResponseDto> {
    const post = await this.prisma.post.findUnique({
      where: { id },
      include: POST_INCLUDE,
    });
    if (!post || post.deletedAt !== null) {
      throw new NotFoundException('Publicación no encontrada');
    }
    // Oculta por moderación: solo su autor la sigue viendo (con el aviso en `hidden`).
    if (post.hiddenAt && post.authorId !== viewerId) {
      throw new NotFoundException('Publicación no encontrada');
    }
    if (!(await this.usersService.canViewContentOf(post.authorId, viewerId))) {
      throw new ForbiddenException('Este perfil es privado');
    }
    // Privacidad de la nota: sin acceso responde igual que si no existiera (no revela que hay).
    if (!(await this.access.canViewPost(post, viewerId))) {
      throw new NotFoundException('Publicación no encontrada');
    }
    return this.toResponse(post, viewerId);
  }

  // ---------------------------------------------------------------------------------------------
  // Moderación (admin etapa 2): ocultar sin borrar, ver lo oculto, validar reportes.
  // ---------------------------------------------------------------------------------------------

  /** Vista de un post para moderadores: ignora ocultamiento y privacidad. */
  async findOneForModeration(id: string, moderatorId: string): Promise<PostResponseDto> {
    const post = await this.prisma.post.findUnique({ where: { id }, include: POST_INCLUDE });
    if (!post) throw new NotFoundException('Publicación no encontrada');
    return this.toResponse(post, moderatorId);
  }

  /** Datos mínimos de un post para moderar (existe aunque esté oculto). */
  async findModerationRef(
    id: string,
  ): Promise<{ id: string; authorId: string; kind: PostKind; hiddenAt: Date | null } | null> {
    return this.prisma.post.findUnique({
      where: { id },
      select: { id: true, authorId: true, kind: true, hiddenAt: true },
    });
  }

  /**
   * Un usuario puede reportar este post: existe, no está oculto y el reportero puede verlo.
   * Devuelve el autor y una copia del contenido para el reporte.
   */
  async getReportableSnapshot(
    id: string,
    reporterId: string,
  ): Promise<{ authorId: string; snapshot: Prisma.InputJsonObject }> {
    const post = await this.prisma.post.findUnique({ where: { id }, include: POST_INCLUDE });
    if (!post || post.hiddenAt) throw new NotFoundException('Publicación no encontrada');
    if (!(await this.usersService.canViewContentOf(post.authorId, reporterId))) {
      throw new NotFoundException('Publicación no encontrada');
    }
    return {
      authorId: post.authorId,
      snapshot: {
        kind: post.kind,
        title: post.title,
        description: post.description?.slice(0, 500) ?? null,
        tags: post.tags,
        mediaCount: post.media.length,
      },
    };
  }

  /** Oculta (`reason` con texto) o vuelve a mostrar (`null`) un post. No se borra nada. */
  async setHidden(id: string, reason: string | null): Promise<void> {
    await this.prisma.post.update({
      where: { id },
      data:
        reason === null
          ? { hiddenAt: null, hiddenReason: null }
          : { hiddenAt: new Date(), hiddenReason: reason },
    });
  }

  /**
   * Feed propio de un usuario: sus publicaciones en el orden que él curó (`position` asc).
   * Filtra `kind: MEDIA` para que el tab Publicaciones no muestre notas — las notas tienen su
   * propio listado (`findNotesByUsername`).
   */
  async findByUsername(
    username: string,
    viewerId: string,
    query: CursorPaginationDto,
  ): Promise<CursorPage<PostResponseDto>> {
    const author = await this.usersService.findByUsername(username);
    if (!author) {
      throw new NotFoundException('Usuario no encontrado');
    }
    if (!(await this.usersService.canViewContentOf(author.id, viewerId))) {
      throw new ForbiddenException('Este perfil es privado');
    }

    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor, isFeedCursor) : null;
    const visible = await this.access.visibleWhere(viewerId);
    const posts = await this.prisma.post.findMany({
      where: {
        authorId: author.id,
        kind: PostKind.MEDIA,
        // `position` no es único: el desempate por `id` es lo que hace que la página siguiente
        // reanude exactamente donde terminó la anterior.
        ...(cursor
          ? { OR: [{ position: { gt: cursor.p } }, { position: cursor.p, id: { gt: cursor.id } }] }
          : {}),
        AND: [visible, this.visibleTo(viewerId)],
      },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      include: POST_INCLUDE,
    });

    const hasMore = posts.length > limit;
    const page = hasMore ? posts.slice(0, limit) : posts;
    const last = page[page.length - 1];
    return {
      items: await this.toResponseList(page, viewerId),
      nextCursor: hasMore && last ? encodeCursor({ p: last.position, id: last.id }) : null,
    };
  }

  /**
   * Notas de un usuario (Fase 4.6), más recientes primero (`createdAt` desc, desempate `id`
   * desc) — a diferencia del feed propio, las notas no tienen orden curado. Misma regla de
   * visibilidad que `findByUsername`.
   */
  async findNotesByUsername(
    username: string,
    viewerId: string,
    query: CursorPaginationDto,
  ): Promise<CursorPage<PostResponseDto>> {
    const author = await this.usersService.findByUsername(username);
    if (!author) {
      throw new NotFoundException('Usuario no encontrado');
    }
    if (!(await this.usersService.canViewContentOf(author.id, viewerId))) {
      throw new ForbiddenException('Este perfil es privado');
    }

    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor, isSavedCursor) : null;
    const visible = await this.access.visibleWhere(viewerId);
    const notes = await this.prisma.post.findMany({
      where: {
        authorId: author.id,
        kind: PostKind.NOTE,
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: new Date(cursor.c) } },
                { createdAt: new Date(cursor.c), id: { lt: cursor.id } },
              ],
            }
          : {}),
        AND: [visible, this.visibleTo(viewerId)],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: POST_INCLUDE,
    });

    const hasMore = notes.length > limit;
    const page = hasMore ? notes.slice(0, limit) : notes;
    const last = page[page.length - 1];
    return {
      items: await this.toResponseList(page, viewerId),
      nextCursor:
        hasMore && last ? encodeCursor({ c: last.createdAt.toISOString(), id: last.id }) : null,
    };
  }

  async update(id: string, authorId: string, dto: UpdatePostDto): Promise<PostResponseDto> {
    const current = await this.findOwnedOrFail(id, authorId);
    // El cuerpo de una nota es otro (`blocks`, no `media`): `PATCH /api/posts/notes/:id` es su
    // endpoint propio. Este solo rechaza el caso mixto explícito en `docs/API-CONTRACTS.md`.
    if (dto.media !== undefined && current.kind !== PostKind.MEDIA) {
      throw new BadRequestException('Esta publicación no acepta medios: es una nota');
    }

    const description = dto.description !== undefined ? dto.description : current.description;
    // Si cambia la descripción, sus `#hashtags` se vuelven a fusionar aunque el cliente no
    // mande `tags`: las etiquetas son el resultado de ambas cosas, no un campo suelto.
    const tags =
      dto.tags !== undefined || dto.description !== undefined
        ? buildTags(dto.tags ?? current.tags, description)
        : current.tags;

    if (dto.media !== undefined) {
      await this.assertMediaIsUsable(dto.media, authorId);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (dto.media !== undefined) {
        // `media` reemplaza la lista completa: borrar y recrear mantiene `order` alineado con
        // el arreglo que mandó el cliente sin diffs frágiles.
        await tx.postMedia.deleteMany({ where: { postId: id } });
      }
      return tx.post.update({
        where: { id },
        data: {
          description: description ?? null,
          tags,
          ...(dto.media !== undefined ? { media: { create: toMediaRows(dto.media) } } : {}),
        },
        include: POST_INCLUDE,
      });
    });

    return this.toResponse(updated, authorId);
  }

  /**
   * Edita una nota. `blocks` presente reemplaza la lista completa (no hay deltas), igual que
   * `media` en publicaciones. Si cambia `title` o `blocks`, las etiquetas se recalculan aunque
   * el cliente no mande `tags` — mismo criterio que `update()`.
   */
  async updateNote(id: string, authorId: string, dto: UpdateNoteDto): Promise<PostResponseDto> {
    const current = await this.findOwnedOrFail(id, authorId);
    if (current.kind !== PostKind.NOTE) {
      throw new BadRequestException('Esta publicación no es una nota');
    }
    if (dto.blocks !== undefined) {
      assertBlocksAreValid(dto.blocks);
    }
    await this.assertNoteAssetsAreUsable(
      dto.coverFileAssetId ?? undefined,
      dto.blocks ?? [],
      authorId,
    );

    const nextVisibility = dto.visibility ?? current.visibility;
    // `undefined` = no tocar la audiencia; arreglo = reemplazarla (vacío = limpiarla).
    let nextAudience: string[] | undefined;
    if (nextVisibility === PostVisibility.GROUP) {
      if (dto.audienceUserIds !== undefined) {
        nextAudience = await this.resolveAudience(authorId, nextVisibility, dto.audienceUserIds);
      } else if (current.visibility !== PostVisibility.GROUP) {
        throw new BadRequestException('Elige las personas del grupo (audienceUserIds)');
      }
    } else {
      if (dto.audienceUserIds !== undefined) {
        throw new BadRequestException('audienceUserIds solo se usa con visibilidad GROUP');
      }
      nextAudience = [];
    }

    const title = dto.title ?? current.title!;
    const blocksForTags: { text?: string | null }[] = dto.blocks ?? current.blocks;
    const tags =
      dto.tags !== undefined || dto.title !== undefined || dto.blocks !== undefined
        ? buildTags(dto.tags ?? current.tags, noteTextForTags(title, blocksForTags))
        : current.tags;

    const updated = await this.prisma.$transaction(async (tx) => {
      if (dto.blocks !== undefined) {
        // `blocks` reemplaza la lista completa: borrar y recrear mantiene `position` alineado
        // con el arreglo del cliente sin diffs frágiles, igual que `media` en publicaciones.
        await tx.postBlock.deleteMany({ where: { postId: id } });
      }
      if (nextAudience !== undefined) {
        await tx.postAudience.deleteMany({ where: { postId: id } });
      }
      return tx.post.update({
        where: { id },
        data: {
          title,
          tags,
          visibility: nextVisibility,
          ...(nextAudience !== undefined && nextAudience.length > 0
            ? { audience: { create: nextAudience.map((userId) => ({ userId })) } }
            : {}),
          coverFileAssetId:
            dto.coverFileAssetId !== undefined ? dto.coverFileAssetId : current.coverFileAssetId,
          ...(dto.blocks !== undefined ? { blocks: { create: toBlockRows(dto.blocks) } } : {}),
        },
        include: POST_INCLUDE,
      });
    });

    return this.toResponse(updated, authorId);
  }

  /**
   * Manda la publicación (o nota) a la **papelera**: soft delete, recuperable
   * `TRASH_RETENTION_DAYS` días (`GET /api/me/trash`). Desaparece de todo menos de la papelera
   * de su autor; sus avisos se limpian (`post.deleted`). Los archivos se conservan hasta la
   * purga (`purge`). Las posiciones restantes conservan su orden relativo aunque quede un
   * hueco: el orden es lo que importa, no que los índices sean consecutivos.
   */
  async remove(id: string, authorId: string): Promise<void> {
    await this.findOwnedOrFail(id, authorId);
    await this.prisma.post.update({ where: { id }, data: { deletedAt: new Date() } });
    this.eventEmitter.emit(DOMAIN_EVENTS.POST_DELETED, { postId: id } satisfies PostDeletedEvent);
  }

  // ---- Papelera (la orquesta el módulo `trash`) ----

  /** Publicaciones y notas en la papelera del autor, más recientemente borradas primero. */
  async listTrashed(authorId: string, limit: number): Promise<TrashedPostRef[]> {
    const posts = await this.prisma.post.findMany({
      where: { authorId, deletedAt: { not: null } },
      orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
      take: limit,
      include: POST_INCLUDE,
    });
    const assets = new Map(
      (await this.filesService.findManyByIds(thumbnailAssetIds(posts))).map((asset) => [
        asset.id,
        asset,
      ]),
    );
    return Promise.all(
      posts.map(async (post) => {
        const assetId = thumbnailAssetIds([post])[0];
        const asset = assetId ? assets.get(assetId) : undefined;
        const thumbnailUrl =
          asset && asset.type === 'IMAGE'
            ? (await this.storageService.getSignedDownload(asset.key)).url
            : null;
        return {
          id: post.id,
          kind: post.kind,
          title:
            post.kind === PostKind.NOTE
              ? (post.title ?? '')
              : (post.description ?? '').slice(0, 80) || null,
          thumbnailUrl,
          deletedAt: post.deletedAt!,
        };
      }),
    );
  }

  /** Saca una publicación de la papelera (solo su autor). `404` si no está en ella. */
  async restore(id: string, authorId: string): Promise<void> {
    const post = await this.prisma.post.findUnique({
      where: { id },
      select: { authorId: true, deletedAt: true },
    });
    if (!post || post.deletedAt === null) {
      throw new NotFoundException('Esa publicación no está en la papelera');
    }
    if (post.authorId !== authorId) {
      throw new ForbiddenException('Esta publicación no es tuya');
    }
    await this.prisma.post.update({ where: { id }, data: { deletedAt: null } });
  }

  /**
   * Borrado definitivo desde la papelera (solo su autor, solo si ya está en ella). Borra la fila
   * y los archivos sueltos que ya nadie use.
   */
  async purgeOwned(id: string, authorId: string): Promise<void> {
    const post = await this.prisma.post.findUnique({
      where: { id },
      include: POST_INCLUDE,
    });
    if (!post || post.deletedAt === null) {
      throw new NotFoundException('Esa publicación no está en la papelera');
    }
    if (post.authorId !== authorId) {
      throw new ForbiddenException('Esta publicación no es tuya');
    }
    await this.purgeRow(post);
  }

  /**
   * Purga lo que lleva en la papelera desde antes de `cutoff` (job diario). Tolera fallos por
   * ítem: registra y sigue con el resto. Devuelve cuántas borró.
   */
  async purgeExpired(cutoff: Date, batch = 200): Promise<number> {
    const expired = await this.prisma.post.findMany({
      where: { deletedAt: { lt: cutoff } },
      orderBy: { deletedAt: 'asc' },
      take: batch,
      include: POST_INCLUDE,
    });
    let purged = 0;
    for (const post of expired) {
      try {
        await this.purgeRow(post);
        purged += 1;
      } catch (error) {
        this.logger.error(`No se pudo purgar la publicación ${post.id}: ${String(error)}`);
      }
    }
    return purged;
  }

  private async purgeRow(post: PostWithRelations): Promise<void> {
    await this.prisma.post.delete({ where: { id: post.id } });
    // Como en Instagram: los archivos subidos directo al publicar (sin carpeta) se van con la
    // publicación; los de la biblioteca se quedan.
    await this.filesService.removeUnusedLoose(fileAssetIdsOf(post), post.authorId);
  }

  /**
   * Reordena el feed propio con la lista **completa** de ids. El conjunto debe coincidir
   * exactamente con las publicaciones del usuario; si no, `400` (ver `API-CONTRACTS.md`).
   */
  async reorder(authorId: string, dto: ReorderPostsDto): Promise<ReorderResponseDto> {
    // Solo `MEDIA`: si `orderedIds` trae el id de una nota, no aparece en `ownedIds` y la
    // comprobación de abajo falla con el mismo 400 — es justo el rechazo que pide el contrato.
    const owned = await this.prisma.post.findMany({
      where: { authorId, kind: PostKind.MEDIA, deletedAt: null },
      select: { id: true },
    });
    const ownedIds = new Set(owned.map((post) => post.id));
    const requestedIds = new Set(dto.orderedIds);

    const matchesExactly =
      requestedIds.size === dto.orderedIds.length &&
      requestedIds.size === ownedIds.size &&
      [...requestedIds].every((id) => ownedIds.has(id));
    if (!matchesExactly) {
      throw new BadRequestException(
        'orderedIds debe contener exactamente una vez cada publicación tuya',
      );
    }

    await this.prisma.$transaction(
      dto.orderedIds.map((id, index) =>
        this.prisma.post.update({ where: { id }, data: { position: index } }),
      ),
    );
    return { reordered: true };
  }

  /**
   * Home feed **v2** (Fase 5), como lo especifica `docs/API-CONTRACTS.md`: dos streams de
   * candidatos —seguidos **más el propio viewer** (S) y descubrimiento (D)—, `rankAt` =
   * `createdAt` + boosts (favorito +12 h en S; afinidad hacia el autor hasta 48 h; afinidad hacia
   * las etiquetas hasta 24 h solo en D; popularidad hasta 24 h; total ≤ 96 h), orden `rankAt`
   * desc con desempate `id` desc y mezcla 4:1 (cada posición múltiplo de 5 viene de D). Un solo
   * `now` por petición: mismo estado y mismo cursor dan la misma página. El ranking solo
   * **reordena** candidatos que ya pasaron los filtros de visibilidad.
   */
  async getHomeFeed(
    viewerId: string,
    query: CursorPaginationDto,
  ): Promise<CursorPage<PostResponseDto>> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor, isHomeCursor) : null;
    const now = new Date();

    const [followedIds, favoriteIds, mutualIds] = await Promise.all([
      this.socialService.getFollowedIds(viewerId),
      this.socialService.getFavoriteIds(viewerId),
      this.socialService.getMutualIds(viewerId),
    ]);

    // Visibilidad (regla de `social`): de los seguidos, se ven los públicos y los de follow
    // mutuo. Un seguido privado que no me sigue de vuelta no aporta nada al home.
    // Cuentas en pie: una cerrada (o suspendida/baneada) no aporta nada, ni siquiera en mutuo.
    const [publicFollowed, activeMutual] = await Promise.all([
      this.usersService.filterPublicIds(followedIds),
      this.usersService.filterActiveUserIds(mutualIds),
    ]);
    const visibleFollowed = new Set([...publicFollowed, ...activeMutual]);
    const favorites = new Set(favoriteIds.filter((id) => visibleFollowed.has(id)));
    // Como en Instagram, lo que el viewer publica entra a su propio home (stream S, sin boost):
    // así ve su publicación arriba apenas la crea, en vez de solo en su perfil.
    const followingIds = [viewerId, ...[...visibleFollowed].filter((id) => id !== viewerId)];

    // Descubrimiento: perfiles públicos que el viewer no sigue (ni él mismo).
    const discoveryIds = await this.usersService.findPublicUserIds([viewerId, ...followedIds]);

    // Privacidad por nota: una sola vez por página, la comparten los dos streams.
    const visible = await this.access.visibleWhere(viewerId);
    const [following, discovery] = await Promise.all([
      this.collectRanked({
        where: { authorId: { in: followingIds }, hiddenAt: null },
        visible,
        mark: cursor?.s ?? null,
        limit,
        score: this.buildScorer(viewerId, 'S', now, favorites),
      }),
      this.collectRanked({
        where: { authorId: { in: discoveryIds }, hiddenAt: null },
        visible,
        mark: cursor?.d ?? null,
        limit,
        score: this.buildScorer(viewerId, 'D', now),
      }),
    ]);

    const items: RankedPost[] = [];
    let sIndex = 0;
    let dIndex = 0;
    for (let position = 1; position <= limit; position += 1) {
      const preferDiscovery = position % DISCOVERY_EVERY === 0;
      const takeFrom = (fromDiscovery: boolean) =>
        fromDiscovery ? discovery.items[dIndex] : following.items[sIndex];

      let fromDiscovery = preferDiscovery;
      let next = takeFrom(fromDiscovery);
      if (!next) {
        // Si el stream que toca se agotó, la posición la llena el otro.
        fromDiscovery = !preferDiscovery;
        next = takeFrom(fromDiscovery);
      }
      if (!next) break;

      if (fromDiscovery) dIndex += 1;
      else sIndex += 1;
      items.push(next);
    }

    // Un stream tiene más si le quedan ítems sin consumir o si cortó por el tope de escaneo.
    const sMore = following.items.length > sIndex || following.capped;
    const dMore = discovery.items.length > dIndex || discovery.capped;
    const nextCursor =
      sMore || dMore
        ? encodeCursor({
            // Si un stream no aportó nada en esta página, conserva su marca anterior para no
            // reiniciarlo desde el principio en la siguiente.
            s: streamMark(following, sIndex, cursor?.s ?? null),
            d: streamMark(discovery, dIndex, cursor?.d ?? null),
          } satisfies HomeCursor)
        : null;

    return {
      items: await this.toResponseList(await this.hydrate(items), viewerId),
      nextCursor,
    };
  }

  /** Carga el `Post` completo (medios y bloques) de los ítems de la página, en su mismo orden. */
  private async hydrate(items: RankedPost[]): Promise<PostWithRelations[]> {
    if (items.length === 0) return [];
    const rows = await this.prisma.post.findMany({
      where: { id: { in: items.map((item) => item.post.id) } },
      include: POST_INCLUDE,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return items.flatMap((item) => byId.get(item.post.id) ?? []);
  }

  /**
   * Popularidad por lote: conteos de likes, comentarios (no ocultos) y guardados de **otras**
   * personas (el autor no cuenta) para cada post. Una sola consulta; posts sin filas → ceros.
   */
  async engagementByPostIds(postIds: string[]): Promise<Map<string, EngagementCounts>> {
    const result = new Map<string, EngagementCounts>();
    if (postIds.length === 0) return result;
    const rows = await this.prisma.$queryRaw<
      { postId: string; likes: number; comments: number; saves: number }[]
    >`
      SELECT p."id" AS "postId",
        (SELECT COUNT(*)::int FROM "likes" l
          WHERE l."postId" = p."id" AND l."userId" <> p."authorId") AS "likes",
        (SELECT COUNT(*)::int FROM "comments" c
          WHERE c."postId" = p."id" AND c."authorId" <> p."authorId" AND c."hiddenAt" IS NULL) AS "comments",
        (SELECT COUNT(*)::int FROM "saved_posts" s
          WHERE s."postId" = p."id" AND s."userId" <> p."authorId") AS "saves"
      FROM "posts" p
      WHERE p."id" = ANY(${postIds}::text[])`;
    for (const row of rows) {
      result.set(row.postId, {
        likes: Number(row.likes),
        comments: Number(row.comments),
        saves: Number(row.saves),
      });
    }
    return result;
  }

  /**
   * Arma el calculador de `rankAt` de una petición. Afinidades y etiquetas se piden por lote y
   * se recuerdan (cada autor/etiqueta se consulta una sola vez); la popularidad, por lote de
   * posts. El stream `S` no usa etiquetas; el favorito solo existe en `S`.
   */
  private buildScorer(
    viewerId: string,
    stream: RankStream,
    now: Date,
    favorites: ReadonlySet<string> = new Set(),
  ): RankScorer {
    const authorAffinity = new Map<string, number>();
    const authorsSeen = new Set<string>();
    const tagAffinity = new Map<string, number>();
    const tagsSeen = new Set<string>();

    return async (posts) => {
      const newAuthors = [...new Set(posts.map((post) => post.authorId))].filter(
        (id) => id !== viewerId && !authorsSeen.has(id),
      );
      const newTags =
        stream === 'D'
          ? [...new Set(posts.flatMap((post) => post.tags))].filter((tag) => !tagsSeen.has(tag))
          : [];
      const [authors, tags, engagement] = await Promise.all([
        newAuthors.length > 0
          ? this.ranking.getAuthorAffinities(viewerId, newAuthors, now)
          : new Map<string, number>(),
        newTags.length > 0
          ? this.ranking.getTagAffinities(viewerId, newTags, now)
          : new Map<string, number>(),
        this.engagementByPostIds(posts.map((post) => post.id)),
      ]);
      for (const id of newAuthors) authorsSeen.add(id);
      for (const tag of newTags) tagsSeen.add(tag);
      for (const [id, value] of authors) authorAffinity.set(id, value);
      for (const [tag, value] of tags) tagAffinity.set(tag, value);

      return posts.map((post) => ({
        post,
        rankAt: computeRankAt({
          createdAt: post.createdAt,
          stream,
          isFavorite: favorites.has(post.authorId),
          effA: authorAffinity.get(post.authorId) ?? 0,
          tagEffSum:
            stream === 'D'
              ? post.tags.reduce((sum, tag) => sum + (tagAffinity.get(tag) ?? 0), 0)
              : 0,
          engagement: engagement.get(post.id),
        }),
      }));
    };
  }

  /**
   * Recolector por lotes de un stream. Lee por `createdAt` desc / `id` desc (lotes de
   * `RANK_BATCH_SIZE`, hasta `RANK_SCAN_LIMIT` filas, o `RANK_SCAN_HARD_LIMIT` mientras no
   * haya ningún ítem), calcula `rankAt`, descarta lo que no sea
   * **estrictamente** posterior a la marca `(rankAt, id)` y devuelve lo recolectado ordenado.
   *
   * Como `createdAt ≤ rankAt ≤ createdAt + 96 h`, solo pueden entrar posts con
   * `createdAt ≤ marca.rankAt`, y todo lo no leído tiene `rankAt ≤ createdAtMínimoLeído + 96 h`.
   * Parada: ya hay `limit + 1` ítems con `rankAt` por encima de esa cota (nada sin leer puede
   * superarlos), o se agotaron las filas, o se llegó al tope de escaneo (límite conocido).
   *
   * Se escanea con un `select` mínimo (`SCAN_SELECT`); el `Post` completo se carga después solo
   * para la página (`hydrate`). Devuelve además `capped` (cortó por el tope: quedan filas sin
   * leer) y `lastScanned`, para que quien pagina emita una marca aunque no haya `limit + 1`.
   */
  private async collectRanked(opts: {
    where: Prisma.PostWhereInput;
    visible: Prisma.PostWhereInput;
    mark: [string, string] | null;
    limit: number;
    score: RankScorer;
  }): Promise<RankedCollection> {
    const { where, visible, mark, limit, score } = opts;
    const authors = (where.authorId as { in?: string[] } | undefined)?.in;
    if (authors && authors.length === 0) return { items: [], capped: false, lastScanned: null };

    const markRank = mark ? new Date(mark[0]) : null;
    if (markRank && Number.isNaN(markRank.getTime())) {
      throw new BadRequestException('Cursor inválido');
    }
    const kept: RankedPost[] = [];
    let after: { createdAt: Date; id: string } | null = null;
    let lastScanned: ScanPost | null = null;
    let scanned = 0;
    let capped = true;

    // Con la página aún vacía se sigue leyendo hasta el tope duro: una página vacía con cursor
    // dejaría quieto el scroll infinito de los clientes.
    const budget = () => (kept.length === 0 ? RANK_SCAN_HARD_LIMIT : RANK_SCAN_LIMIT);
    while (scanned < budget()) {
      const position: Prisma.PostWhereInput = after
        ? {
            OR: [
              { createdAt: { lt: after.createdAt } },
              { createdAt: after.createdAt, id: { lt: after.id } },
            ],
          }
        : mark && markRank
          ? // `rankAt ≥ createdAt`: con `createdAt` igual al de la marca solo puede ir después si
            // su `id` es menor (si `rankAt` es mayor, va antes). Así la marca siempre avanza.
            {
              OR: [{ createdAt: { lt: markRank } }, { createdAt: markRank, id: { lt: mark[1] } }],
            }
          : {};
      const batch: ScanPost[] = await this.prisma.post.findMany({
        where: { AND: [where, visible, position] },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: Math.min(RANK_BATCH_SIZE, budget() - scanned),
        select: SCAN_SELECT,
      });
      if (batch.length === 0) {
        capped = false;
        break;
      }
      scanned += batch.length;

      for (const item of await score(batch)) {
        if (!mark || isAfterMark(item, mark)) kept.push(item);
      }

      const last = batch[batch.length - 1];
      after = { createdAt: last.createdAt, id: last.id };
      lastScanned = last;
      if (batch.length < RANK_BATCH_SIZE) {
        capped = false;
        break;
      }

      const unreadCeiling = last.createdAt.getTime() + MAX_BOOST_MS;
      const settled = kept.filter((item) => item.rankAt.getTime() > unreadCeiling).length;
      if (settled >= limit + 1) {
        capped = false;
        break;
      }
    }

    return { items: kept.sort(compareRanked), capped, lastScanned };
  }

  /**
   * Explore (`GET /api/explore`, Fase 9): publicaciones `MEDIA` de perfiles públicos activos que
   * el viewer no sigue (y que no son suyas), ordenadas por `rankAt` del stream D (afinidad,
   * etiquetas y popularidad sobre la fecha). *Límite conocido:* igual que el stream de
   * descubrimiento del home, parte de la lista de ids de autores públicos (ver
   * `UsersService.findPublicUserIds`) y escanea hasta `RANK_SCAN_LIMIT` filas por petición
   * (`RANK_SCAN_HARD_LIMIT` mientras la página siga vacía).
   */
  async explore(
    viewerId: string,
    query: CursorPaginationDto,
  ): Promise<CursorPage<PostResponseDto>> {
    const followedIds = await this.socialService.getFollowedIds(viewerId);
    const authorIds = await this.usersService.findPublicUserIds([viewerId, ...followedIds]);
    return this.listRanked(
      viewerId,
      { authorId: { in: authorIds }, kind: PostKind.MEDIA, media: { some: {} }, hiddenAt: null },
      query,
    );
  }

  /**
   * Búsqueda de publicaciones (`type=posts`, solo `MEDIA`: descripción y etiquetas) o notas
   * (`type=notes`: título, texto de los bloques y etiquetas). `#etiqueta` busca solo por esa
   * etiqueta. **Solo** entre autores que el viewer puede ver (`findVisibleAuthorIds`): públicos,
   * follow mutuo y él mismo. Orden v2: `rankAt` del stream D.
   */
  async search(
    viewerId: string,
    type: 'posts' | 'notes',
    q: string,
    query: CursorPaginationDto,
  ): Promise<CursorPage<PostResponseDto>> {
    const term = q.trim();
    const isTag = term.startsWith('#');
    const tag = isTag ? normalizeTag(term) : null;
    if (term.length === 0 || (isTag && !tag)) {
      return { items: [], nextCursor: null };
    }
    const authorIds = await this.usersService.findVisibleAuthorIds(viewerId);
    if (authorIds.length === 0) return { items: [], nextCursor: null };

    const kind = type === 'notes' ? PostKind.NOTE : PostKind.MEDIA;
    const contains = { contains: term, mode: 'insensitive' as const };
    const tagMatch = /\s/.test(term) ? null : normalizeTag(term);
    let match: Prisma.PostWhereInput;
    if (isTag) {
      match = { tags: { has: tag! } };
    } else if (kind === PostKind.NOTE) {
      match = {
        OR: [
          { title: contains },
          { blocks: { some: { text: contains } } },
          ...(tagMatch ? [{ tags: { has: tagMatch } }] : []),
        ],
      };
    } else {
      match = {
        OR: [{ description: contains }, ...(tagMatch ? [{ tags: { has: tagMatch } }] : [])],
      };
    }
    return this.listRanked(
      viewerId,
      { authorId: { in: authorIds }, kind, hiddenAt: null, ...match },
      query,
    );
  }

  /** Página por `rankAt` (stream D) sobre un `where` ya restringido por autor. */
  private async listRanked(
    viewerId: string,
    where: Prisma.PostWhereInput,
    query: CursorPaginationDto,
  ): Promise<CursorPage<PostResponseDto>> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor, isSavedCursor) : null;
    const now = new Date();
    const visible = await this.access.visibleWhere(viewerId);
    const ranked = await this.collectRanked({
      where,
      visible,
      mark: cursor ? [cursor.c, cursor.id] : null,
      limit,
      score: this.buildScorer(viewerId, 'D', now),
    });
    const hasMore = ranked.items.length > limit;
    const page = hasMore ? ranked.items.slice(0, limit) : ranked.items;
    // Si cortó por el tope de escaneo quedan filas sin leer: se emite marca aunque no haya más.
    const mark = hasMore || ranked.capped ? streamMark(ranked, page.length, null) : null;
    return {
      items: await this.toResponseList(await this.hydrate(page), viewerId),
      nextCursor: mark ? encodeCursor({ c: mark[0], id: mark[1] }) : null,
    };
  }

  /** Guardados del usuario, más recientes primero, con el `Post` completo embebido. */
  async listSaved(
    userId: string,
    query: CursorPaginationDto,
  ): Promise<CursorPage<SavedPostItemDto>> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor, isSavedCursor) : null;
    const rows = await this.prisma.savedPost.findMany({
      where: {
        userId,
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
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    // El `Post` completo (medios firmados, contadores…) se arma con `findManyByIdsForViewer`:
    // la fila de `saved_posts` solo tiene el `postId`.
    const found = await this.findManyByIdsForViewer(
      page.map((row) => row.postId),
      userId,
    );
    // Un guardado de una cuenta que dejó de ser visible (privada sin follow mutuo, baneada o
    // suspendida) no se muestra, igual que en notificaciones.
    const authorIds = [...new Set([...found.values()].map((post) => post.author.id))];
    const activeAuthors = await this.usersService.filterActiveUserIds(authorIds);
    const canView = new Map<string, boolean>(
      await Promise.all(
        authorIds.map(
          async (id) =>
            [
              id,
              activeAuthors.has(id) && (await this.usersService.canViewContentOf(id, userId)),
            ] as const,
        ),
      ),
    );
    const posts = new Map([...found].filter(([, post]) => canView.get(post.author.id)));

    return {
      items: page.flatMap((row): SavedPostItemDto[] => {
        const post = posts.get(row.postId);
        return post ? [{ post, savedAt: row.createdAt }] : [];
      }),
      nextCursor:
        hasMore && last ? encodeCursor({ c: last.createdAt.toISOString(), id: last.id }) : null,
    };
  }

  /**
   * Varios posts por id, ya armados como `PostResponseDto` para este viewer. La usa `listSaved`:
   * la fila de guardado solo tiene el `postId`, y este método es el que sabe construir la forma
   * completa de `Post` (medios firmados, contadores…).
   */
  async findManyByIdsForViewer(
    ids: string[],
    viewerId: string,
  ): Promise<Map<string, PostResponseDto>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const visible = await this.access.visibleWhere(viewerId);
    const posts = await this.prisma.post.findMany({
      where: { id: { in: unique }, AND: [visible, this.visibleTo(viewerId)] },
      include: POST_INCLUDE,
    });
    const responses = await this.toResponseList(posts, viewerId);
    return new Map(responses.map((post) => [post.id, post]));
  }

  /**
   * Cuántas publicaciones de un `kind` tiene cada autor, en una sola consulta agrupada. Lo
   * consume `users` dos veces (`MEDIA` para `postsCount`, `NOTE` para `notesCount`) para la
   * cabecera de perfil: el conteo es un dato de **este** dominio, así que `users` lo pide por
   * servicio en vez de contar la tabla `posts` por su cuenta (regla 7 de `AGENTS.md`). Los
   * autores sin filas de ese `kind` no salen en el `groupBy`; quien llama resuelve la ausencia
   * como `0`.
   */
  async countByAuthorIds(
    authorIds: string[],
    kind: PostKind,
    viewerId?: string,
  ): Promise<Map<string, number>> {
    const unique = [...new Set(authorIds)];
    if (unique.length === 0) return new Map();
    // Las notas se cuentan **para quien mira**: una nota privada no cuenta (ni se delata) a
    // quien no puede verla. Las publicaciones `MEDIA` son siempre públicas.
    const visible: Prisma.PostWhereInput =
      kind === PostKind.NOTE ? await this.access.visibleWhere(viewerId) : { deletedAt: null };
    const grouped = await this.prisma.post.groupBy({
      by: ['authorId'],
      where: { authorId: { in: unique }, kind, AND: [visible] },
      _count: { _all: true },
    });
    return new Map(grouped.map((row) => [row.authorId, row._count._all]));
  }

  /**
   * Audiencia de una nota: solo `GROUP` la admite (y la exige). Devuelve los ids validados
   * (`PostAccessService.assertAudience`) o `[]` para el resto de visibilidades.
   */
  private async resolveAudience(
    authorId: string,
    visibility: PostVisibility,
    audienceUserIds: string[] | undefined,
  ): Promise<string[]> {
    if (visibility === PostVisibility.GROUP) {
      return this.access.assertAudience(authorId, audienceUserIds ?? []);
    }
    if (audienceUserIds !== undefined && audienceUserIds.length > 0) {
      throw new BadRequestException('audienceUserIds solo se usa con visibilidad GROUP');
    }
    return [];
  }

  /** Audiencias de las notas `GROUP` **del propio viewer** de esta página (una consulta). */
  private async loadAudiences(
    posts: PostWithRelations[],
    viewerId: string,
  ): Promise<Map<string, UserPublicView[]>> {
    const own = posts.filter(
      (post) =>
        post.authorId === viewerId &&
        post.kind === PostKind.NOTE &&
        post.visibility === PostVisibility.GROUP,
    );
    if (own.length === 0) return new Map();
    const rows = await this.prisma.postAudience.findMany({
      where: { postId: { in: own.map((post) => post.id) } },
      orderBy: { createdAt: 'asc' },
    });
    const views = await this.usersService.getPublicViewsByIds(
      rows.map((row) => row.userId),
      viewerId,
    );
    const byPost = new Map<string, UserPublicView[]>();
    for (const row of rows) {
      const view = views.get(row.userId);
      if (!view) continue;
      byPost.set(row.postId, [...(byPost.get(row.postId) ?? []), view]);
    }
    return byPost;
  }

  private async findOwnedOrFail(id: string, authorId: string): Promise<PostWithRelations> {
    const post = await this.prisma.post.findUnique({
      where: { id },
      include: POST_INCLUDE,
    });
    if (!post || post.deletedAt !== null) {
      throw new NotFoundException('Publicación no encontrada');
    }
    if (post.authorId !== authorId) {
      throw new ForbiddenException('Esta publicación no es tuya');
    }
    return post;
  }

  /**
   * Los medios deben ser archivos **de la biblioteca del autor** y no repetirse dentro de la
   * misma publicación (la base lo garantiza con un índice único; aquí se responde 400 claro).
   */
  private async assertMediaIsUsable(media: PostMediaInputDto[], authorId: string): Promise<void> {
    const ids = media.map((item) => item.fileAssetId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('No repitas el mismo archivo en una publicación');
    }
    await this.filesService.findOwnedByUser(ids, authorId);
  }

  /**
   * La portada y las imágenes de bloques `IMAGE` de una nota deben ser archivos **de tipo
   * IMAGE** de la biblioteca del autor (404/403 los resuelve `findOwnedByUser`; el tipo se
   * valida aquí porque es una regla propia de notas, no de la biblioteca en general).
   */
  private async assertNoteAssetsAreUsable(
    coverFileAssetId: string | null | undefined,
    blocks: NoteBlockInputDto[],
    authorId: string,
  ): Promise<void> {
    const imageBlockIds = blocks
      .filter((block) => block.type === PostBlockType.IMAGE)
      .map((block) => block.fileAssetId!);
    const ids = [...imageBlockIds, ...(coverFileAssetId ? [coverFileAssetId] : [])];
    if (ids.length === 0) return;

    const assets = await this.filesService.findOwnedByUser(ids, authorId);
    const nonImage = assets.some((asset) => asset.type !== 'IMAGE');
    if (nonImage) {
      throw new BadRequestException('La portada y las imágenes de bloques deben ser de tipo IMAGE');
    }
  }

  /** Un post oculto por moderación solo lo ve su autor. */
  private visibleTo(viewerId: string): Prisma.PostWhereInput {
    return { OR: [{ hiddenAt: null }, { authorId: viewerId }] };
  }

  private async toResponse(post: PostWithRelations, viewerId: string): Promise<PostResponseDto> {
    const [response] = await this.toResponseList([post], viewerId);
    return response;
  }

  private async toResponseList(
    posts: PostWithRelations[],
    viewerId: string,
  ): Promise<PostResponseDto[]> {
    if (posts.length === 0) {
      return [];
    }
    const [authors, interactions] = await Promise.all([
      this.usersService.getPublicViewsByIds(
        posts.map((post) => post.authorId),
        viewerId,
      ),
      // Likes, guardados y comentarios en una sola pasada agregada para toda la página, no
      // consulta por consulta — mismo criterio que `UsersService.getPublicViewsByIds`.
      this.postInteractions.getInteractionInfoFor(
        posts.map((post) => post.id),
        viewerId,
      ),
    ]);
    const assetIds = [
      ...posts.flatMap((post) => post.media.map((item) => item.fileAssetId)),
      ...posts.flatMap((post) =>
        post.blocks.flatMap((block) => (block.fileAssetId ? [block.fileAssetId] : [])),
      ),
      ...posts.flatMap((post) => (post.coverFileAssetId ? [post.coverFileAssetId] : [])),
    ];
    const assets = new Map(
      (await this.filesService.findManyByIds(assetIds)).map((asset) => [asset.id, asset]),
    );
    const audiences = await this.loadAudiences(posts, viewerId);

    return Promise.all(
      posts.map((post) =>
        this.buildPostView(post, viewerId, authors, assets, interactions, audiences),
      ),
    );
  }

  private async buildPostView(
    post: PostWithRelations,
    viewerId: string,
    authors: Map<string, UserPublicView>,
    assets: Map<string, LibraryAssetRef>,
    interactions: Map<string, PostInteractionInfo>,
    audiences: Map<string, UserPublicView[]>,
  ): Promise<PostResponseDto> {
    const author = authors.get(post.authorId);
    if (!author) {
      throw new NotFoundException('Autor no encontrado');
    }

    const isAuthor = post.authorId === viewerId;
    const interaction = interactions.get(post.id) ?? EMPTY_POST_INTERACTION;
    const base = {
      id: post.id,
      kind: post.kind,
      author,
      description: post.description,
      tags: post.tags,
      createdAt: post.createdAt,
      viewerHasLiked: interaction.viewerHasLiked,
      viewerHasSaved: interaction.viewerHasSaved,
      ...(isAuthor ? { likeCount: interaction.likeCount } : {}),
      commentCount: interaction.commentCount,
      // Solo llega a su autor y a moderadores (los demás nunca reciben un post oculto).
      ...(post.hiddenAt ? { hidden: { at: post.hiddenAt, reason: post.hiddenReason } } : {}),
    };

    if (post.kind === PostKind.NOTE) {
      const blocks = await Promise.all(
        post.blocks.map((block) => this.buildBlockView(block, assets)),
      );
      const cover = post.coverFileAssetId
        ? await this.buildAssetView(assets.get(post.coverFileAssetId))
        : null;
      return {
        ...base,
        title: post.title ?? '',
        excerpt: deriveExcerpt(post.blocks),
        cover,
        blocks,
        visibility: post.visibility,
        // La audiencia solo la conoce el autor (nadie más sabe quién más ve la nota).
        ...(isAuthor && post.visibility === PostVisibility.GROUP
          ? { audience: audiences.get(post.id) ?? [] }
          : {}),
      };
    }

    const media = await Promise.all(
      post.media
        .filter((item) => assets.has(item.fileAssetId))
        .map((item) => this.buildMediaView(item, assets.get(item.fileAssetId)!)),
    );
    return { ...base, position: post.position, media };
  }

  private async buildBlockView(
    block: PostBlock,
    assets: Map<string, LibraryAssetRef>,
  ): Promise<PostBlockResponseDto> {
    const image = block.fileAssetId
      ? await this.buildAssetView(assets.get(block.fileAssetId))
      : null;
    return {
      position: block.position,
      type: block.type,
      text: block.text,
      caption: block.caption,
      image,
    };
  }

  /** Firma una imagen suelta (portada de nota o imagen de un bloque) sin el `id`/`order` que sí
   * necesita `PostMediaResponseDto`. */
  private async buildAssetView(asset?: LibraryAssetRef): Promise<PostImageResponseDto | null> {
    if (!asset) return null;
    const { url, expiresAt } = await this.storageService.getSignedDownload(asset.key);
    return {
      fileAssetId: asset.id,
      url,
      expiresAt,
      width: asset.width,
      height: asset.height,
    };
  }

  private async buildMediaView(
    media: PostMedia,
    asset: LibraryAssetRef,
  ): Promise<PostMediaResponseDto> {
    const { url, expiresAt } = await this.storageService.getSignedDownload(asset.key);
    return {
      id: media.id,
      fileAssetId: media.fileAssetId,
      order: media.order,
      type: asset.type,
      url,
      expiresAt,
      // Las dimensiones son del archivo de biblioteca; lo que el cliente mande al publicar
      // manda por encima (útil si alguna vez recorta un medio al publicarlo).
      width: media.width ?? asset.width,
      height: media.height ?? asset.height,
    };
  }
}

/** Orden del home: `rankAt` desc, desempate por `id` desc. */
function compareRanked(a: RankedPost, b: RankedPost): number {
  const byRank = b.rankAt.getTime() - a.rankAt.getTime();
  if (byRank !== 0) return byRank;
  return a.post.id === b.post.id ? 0 : a.post.id < b.post.id ? 1 : -1;
}

/** `true` si el ítem va **estrictamente después** de la marca `(rankAt, id)` en el orden del feed. */
function isAfterMark(item: RankedPost, mark: [string, string]): boolean {
  const markRank = new Date(mark[0]).getTime();
  const rank = item.rankAt.getTime();
  return rank < markRank || (rank === markRank && item.post.id < mark[1]);
}

function markOf(item: RankedPost): [string, string] {
  return [item.rankAt.toISOString(), item.post.id];
}

/**
 * Marca de reanudación de un stream tras consumir `consumed` de sus ítems: la del último
 * consumido; si no consumió ninguno y no quedan ítems, pero cortó por el tope de escaneo, la de
 * la última fila leída (`[createdAt, id]`, siempre avanza); si no, conserva la `previous`.
 */
function streamMark(
  collection: RankedCollection,
  consumed: number,
  previous: [string, string] | null,
): [string, string] | null {
  if (consumed > 0) return markOf(collection.items[consumed - 1]);
  if (collection.items.length === 0 && collection.capped && collection.lastScanned) {
    return [collection.lastScanned.createdAt.toISOString(), collection.lastScanned.id];
  }
  return previous;
}

/** Filas de `post_media` a partir del arreglo del cliente: el índice **es** el orden. */
function toMediaRows(media: PostMediaInputDto[]) {
  return media.map((item, index) => ({
    fileAssetId: item.fileAssetId,
    order: index,
    width: item.width ?? null,
    height: item.height ?? null,
  }));
}

/** Filas de `post_blocks` a partir del arreglo del cliente: el índice **es** `position`. */
function toBlockRows(blocks: NoteBlockInputDto[]) {
  return blocks.map((block, index) => ({
    position: index,
    type: block.type,
    text: block.text ?? null,
    fileAssetId: block.fileAssetId ?? null,
    caption: block.caption ?? null,
  }));
}

/** Todos los archivos que usa un post: medios, portada de nota e imágenes de sus bloques. */
function fileAssetIdsOf(post: PostWithRelations): string[] {
  const ids = [
    ...post.media.map((item) => item.fileAssetId),
    ...post.blocks.map((block) => block.fileAssetId),
    post.coverFileAssetId,
  ];
  return [...new Set(ids.filter((id): id is string => id !== null))];
}

/** Primer archivo "mostrable" de cada post (portada de nota, primer medio) para las miniaturas. */
function thumbnailAssetIds(posts: PostWithRelations[]): string[] {
  return posts.flatMap((post) => {
    const id =
      post.kind === PostKind.NOTE
        ? (post.coverFileAssetId ?? post.blocks.find((b) => b.fileAssetId)?.fileAssetId)
        : post.media[0]?.fileAssetId;
    return id ? [id] : [];
  });
}
