import { Injectable } from '@nestjs/common';
import { CursorPage, DEFAULT_PAGE_LIMIT } from '../common/dto/cursor-pagination.dto';
import { CursorPaginationDto } from '../common/dto/cursor-pagination.dto';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.util';
import { PostResponseDto } from '../posts/dto/post-response.dto';
import { PostsService } from '../posts/posts.service';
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

/**
 * Orquesta la búsqueda y el explore. No consulta tablas ajenas: las cuentas las busca `users` y
 * las publicaciones `posts`, cada uno aplicando la regla de visibilidad en su dominio.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly usersService: UsersService,
    private readonly postsService: PostsService,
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
    const ids = await this.usersService.searchUserIds(query.q, limit + 1, offset);
    const hasMore = ids.length > limit;
    const pageIds = hasMore ? ids.slice(0, limit) : ids;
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
}
