import { BadRequestException } from '@nestjs/common';
import { encodeCursor } from '../common/pagination/cursor.util';
import { PostsService } from '../posts/posts.service';
import { RankingService } from '../ranking/ranking.service';
import { UsersService } from '../users/users.service';
import { SearchService } from './search.service';

describe('SearchService', () => {
  let service: SearchService;
  let users: { searchUserMatches: jest.Mock; getPublicViewsByIds: jest.Mock };
  let ranking: { getAuthorAffinities: jest.Mock };
  let posts: { search: jest.Mock; explore: jest.Mock };

  beforeEach(() => {
    users = {
      searchUserMatches: jest.fn().mockResolvedValue([]),
      getPublicViewsByIds: jest.fn().mockResolvedValue(new Map()),
    };
    posts = {
      search: jest.fn().mockResolvedValue({ items: [], nextCursor: null }),
      explore: jest.fn().mockResolvedValue({ items: [], nextCursor: null }),
    };
    ranking = { getAuthorAffinities: jest.fn().mockResolvedValue(new Map()) };
    service = new SearchService(
      users as unknown as UsersService,
      posts as unknown as PostsService,
      ranking as unknown as RankingService,
    );
  });

  it('users: conserva el orden de relevancia, pide uno de más y arma el cursor', async () => {
    users.searchUserMatches.mockResolvedValue([
      { id: 'c', tier: 0 },
      { id: 'a', tier: 1 },
      { id: 'b', tier: 1 },
    ]);
    users.getPublicViewsByIds.mockResolvedValue(
      new Map([
        ['a', { id: 'a' }],
        ['b', { id: 'b' }],
        ['c', { id: 'c' }],
      ]),
    );

    const page = await service.search('viewer', { q: 'ad', type: 'users', limit: 2 });

    expect(users.searchUserMatches).toHaveBeenCalledWith('ad', 200);
    expect((page.items as { id: string }[]).map((item) => item.id)).toEqual(['c', 'a']);
    expect(page.nextCursor).toBe(encodeCursor({ o: 2 }));
    expect(users.getPublicViewsByIds).toHaveBeenCalledWith(['c', 'a'], 'viewer');
  });

  it('users: sin más resultados no hay cursor, y un cursor basura es 400', async () => {
    users.searchUserMatches.mockResolvedValue([{ id: 'a', tier: 0 }]);
    users.getPublicViewsByIds.mockResolvedValue(new Map([['a', { id: 'a' }]]));
    expect((await service.search('v', { q: 'a', type: 'users' })).nextCursor).toBeNull();

    await expect(
      service.search('v', { q: 'a', type: 'users', cursor: 'basura' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.search('v', { q: 'a', type: 'users', cursor: encodeCursor({ o: -5 }) }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('users: la afinidad reordena dentro del mismo nivel, nunca entre niveles', async () => {
    users.searchUserMatches.mockResolvedValue([
      { id: 'exacto', tier: 0 },
      { id: 'p1', tier: 1 },
      { id: 'p2', tier: 1 },
      { id: 'p3', tier: 1 },
      { id: 'contiene', tier: 3 },
    ]);
    // `contiene` tiene la mayor afinidad pero es de un nivel peor; `p3` > `p2` > `p1` por afinidad.
    ranking.getAuthorAffinities.mockResolvedValue(
      new Map([
        ['contiene', 99],
        ['p3', 7],
        ['p2', 3],
      ]),
    );
    users.getPublicViewsByIds.mockResolvedValue(new Map());

    await service.search('viewer', { q: 'x', type: 'users', limit: 10 });

    expect(users.getPublicViewsByIds).toHaveBeenCalledWith(
      ['exacto', 'p3', 'p2', 'p1', 'contiene'],
      'viewer',
    );
    expect(ranking.getAuthorAffinities).toHaveBeenCalledWith(
      'viewer',
      ['exacto', 'p1', 'p2', 'p3', 'contiene'],
      expect.any(Date),
    );
  });

  it('users: sin afinidad (empate) respeta el orden original; pagina por offset en el pool', async () => {
    const pool = Array.from({ length: 5 }, (_, n) => ({ id: `u${n}`, tier: 2 }));
    users.searchUserMatches.mockResolvedValue(pool);
    users.getPublicViewsByIds.mockResolvedValue(new Map());

    const first = await service.search('v', { q: 'u', type: 'users', limit: 2 });
    expect(users.getPublicViewsByIds).toHaveBeenLastCalledWith(['u0', 'u1'], 'v');
    expect(first.nextCursor).toBe(encodeCursor({ o: 2 }));

    await service.search('v', { q: 'u', type: 'users', limit: 2, cursor: first.nextCursor! });
    expect(users.getPublicViewsByIds).toHaveBeenLastCalledWith(['u2', 'u3'], 'v');

    const last = await service.search('v', {
      q: 'u',
      type: 'users',
      limit: 2,
      cursor: encodeCursor({ o: 4 }),
    });
    expect(users.getPublicViewsByIds).toHaveBeenLastCalledWith(['u4'], 'v');
    expect(last.nextCursor).toBeNull();
  });

  it('users: sin coincidencias no consulta afinidades', async () => {
    const page = await service.search('v', { q: 'zzz', type: 'users' });
    expect(page).toEqual({ items: [], nextCursor: null });
    expect(ranking.getAuthorAffinities).not.toHaveBeenCalled();
  });

  it('posts y notes delegan en PostsService; explore también', async () => {
    await service.search('v', { q: 'x', type: 'notes' });
    expect(posts.search).toHaveBeenCalledWith('v', 'notes', 'x', { q: 'x', type: 'notes' });
    await service.explore('v', { limit: 5 });
    expect(posts.explore).toHaveBeenCalledWith('v', { limit: 5 });
  });
});
