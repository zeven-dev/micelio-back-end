import { Injectable } from '@nestjs/common';
import { CursorPage, DEFAULT_PAGE_LIMIT } from '../common/dto/cursor-pagination.dto';
import { CursorPaginationDto } from '../common/dto/cursor-pagination.dto';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.util';
import { PostResponseDto } from '../posts/dto/post-response.dto';
import { PostsService } from '../posts/posts.service';
import { RankingService } from '../ranking/ranking.service';
import { UserPublicView, UsersService } from '../users/users.service';
import { SearchQueryDto } from './dto/search-query.dto';

/** Cursor de la búsqueda de cuentas: posición (offset) dentro del orden de relevancia. */
interface UsersCursor {
  o: number;
}

function isUsersCursor(value: unknown): value is UsersCursor {
  const cursor = value as UsersCursor | null;
  return (
    typeof cursor?.o === 'number' &&
    Number.isInteger(cursor.o) &&
    cursor.o >= 0 &&
    cursor.o < 10_000
  );
}

/** Coincidencias de texto que se reordenan por afinidad; la paginación es por offset dentro. */
const USER_SEARCH_POOL = 200;

/**
 * Orquesta la búsqueda y el explore. No consulta tablas ajenas: las cuentas las busca `users` y
 * las publicaciones `posts`, cada uno aplicando la regla de visibilidad en su dominio.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly usersService: UsersService,
    private readonly postsService: PostsService,
    // Solo lectura de afinidades (orden de cuentas); `ranking` no importa `search`.
    private readonly rankingService: RankingService,
  ) {}

  search(
    viewerId: string,
    query: SearchQueryDto,
  ): Promise<CursorPage<UserPublicView> | CursorPage<PostResponseDto>> {
    if (query.type === 'users') {
      return this.searchUsers(viewerId, query);
    }
    return this.postsService.search(viewerId, query.type, query.q, query);
  }

  explore(viewerId: string, query: CursorPaginationDto): Promise<CursorPage<PostResponseDto>> {
    return this.postsService.explore(viewerId, query);
  }

  private async searchUsers(
    viewerId: string,
    query: SearchQueryDto,
  ): Promise<CursorPage<UserPublicView>> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const offset = query.cursor ? decodeCursor(query.cursor, isUsersCursor).o : 0;
    const ids = await this.rankUsers(viewerId, query.q);
    const window = ids.slice(offset, offset + limit + 1);
    const hasMore = window.length > limit;
    const pageIds = hasMore ? window.slice(0, limit) : window;
    const views = await this.usersService.getPublicViewsByIds(pageIds, viewerId);
    return {
      // `getPublicViewsByIds` devuelve un mapa: el orden de relevancia lo da `pageIds`.
      items: pageIds.flatMap((id) => {
        const view = views.get(id);
        return view ? [view] : [];
      }),
      nextCursor: hasMore ? encodeCursor({ o: offset + limit } satisfies UsersCursor) : null,
    };
  }

  /**
   * Hasta 200 coincidencias de texto (`UsersService.searchUserMatches`, ya por nivel, seguidores
   * y username) reordenadas por afinidad del viewer: nivel textual primero, luego `effA` desc y,
   * a igualdad, el orden original. La afinidad **nunca** cruza de nivel.
   */
  private async rankUsers(viewerId: string, q: string): Promise<string[]> {
    const matches = await this.usersService.searchUserMatches(q, USER_SEARCH_POOL);
    if (matches.length === 0) return [];
    const affinity = await this.rankingService.getAuthorAffinities(
      viewerId,
      matches.map((match) => match.id),
      new Date(),
    );
    return matches
      .map((match, position) => ({ ...match, position, effA: affinity.get(match.id) ?? 0 }))
      .sort((a, b) => a.tier - b.tier || b.effA - a.effA || a.position - b.position)
      .map((match) => match.id);
  }
}
