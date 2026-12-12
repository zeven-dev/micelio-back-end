import { BadRequestException } from '@nestjs/common';
import { encodeCursor } from '../common/pagination/cursor.util';
import { PostsService } from '../posts/posts.service';
import { UsersService } from '../users/users.service';
import { SearchService } from './search.service';

describe('SearchService', () => {
  let service: SearchService;
  let users: { searchUserIds: jest.Mock; getPublicViewsByIds: jest.Mock };
  let posts: { search: jest.Mock; explore: jest.Mock };

  beforeEach(() => {
    users = {
      searchUserIds: jest.fn().mockResolvedValue([]),
      getPublicViewsByIds: jest.fn().mockResolvedValue(new Map()),
    };
    posts = {
      search: jest.fn().mockResolvedValue({ items: [], nextCursor: null }),
      explore: jest.fn().mockResolvedValue({ items: [], nextCursor: null }),
    };
    service = new SearchService(users as unknown as UsersService, posts as unknown as PostsService);
  });

  it('users: conserva el orden de relevancia, pide uno de más y arma el cursor', async () => {
    users.searchUserIds.mockResolvedValue(['c', 'a', 'b']);
    users.getPublicViewsByIds.mockResolvedValue(
      new Map([
        ['a', { id: 'a' }],
        ['b', { id: 'b' }],
        ['c', { id: 'c' }],
      ]),
    );

    const page = await service.search('viewer', { q: 'ad', type: 'users', limit: 2 });

    expect(users.searchUserIds).toHaveBeenCalledWith('ad', 3, 0);
    expect((page.items as { id: string }[]).map((item) => item.id)).toEqual(['c', 'a']);
    expect(page.nextCursor).toBe(encodeCursor({ o: 2 }));
    expect(users.getPublicViewsByIds).toHaveBeenCalledWith(['c', 'a'], 'viewer');
  });

  it('users: sin más resultados no hay cursor, y un cursor basura es 400', async () => {
    users.searchUserIds.mockResolvedValue(['a']);
    users.getPublicViewsByIds.mockResolvedValue(new Map([['a', { id: 'a' }]]));
    expect((await service.search('v', { q: 'a', type: 'users' })).nextCursor).toBeNull();

    await expect(
      service.search('v', { q: 'a', type: 'users', cursor: 'basura' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.search('v', { q: 'a', type: 'users', cursor: encodeCursor({ o: -5 }) }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('posts y notes delegan en PostsService; explore también', async () => {
    await service.search('v', { q: 'x', type: 'notes' });
    expect(posts.search).toHaveBeenCalledWith('v', 'notes', 'x', { q: 'x', type: 'notes' });
    await service.explore('v', { limit: 5 });
    expect(posts.explore).toHaveBeenCalledWith('v', { limit: 5 });
  });
});
