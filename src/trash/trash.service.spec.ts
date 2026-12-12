import { ConfigService } from '@nestjs/config';
import { FoldersService } from '../folders/folders.service';
import { PostsService } from '../posts/posts.service';
import { TrashService } from './trash.service';

const DAY = 24 * 60 * 60 * 1000;

describe('TrashService', () => {
  let service: TrashService;
  let posts: Record<string, jest.Mock>;
  let folders: Record<string, jest.Mock>;

  beforeEach(() => {
    posts = {
      listTrashed: jest.fn().mockResolvedValue([]),
      restore: jest.fn().mockResolvedValue(undefined),
      purgeOwned: jest.fn().mockResolvedValue(undefined),
      purgeExpired: jest.fn().mockResolvedValue(0),
    };
    folders = {
      listTrashed: jest.fn().mockResolvedValue([]),
      restore: jest.fn().mockResolvedValue(undefined),
      purgeOwned: jest.fn().mockResolvedValue(undefined),
      purgeExpired: jest.fn().mockResolvedValue(0),
    };
    service = new TrashService(
      posts as unknown as PostsService,
      folders as unknown as FoldersService,
      { get: jest.fn(() => 30) } as unknown as ConfigService,
    );
  });

  it('junta publicaciones, notas y carpetas, más recientes primero, con la fecha de purga', async () => {
    const t1 = new Date('2026-12-01T00:00:00Z');
    const t2 = new Date('2026-12-05T00:00:00Z');
    const t3 = new Date('2026-12-03T00:00:00Z');
    posts.listTrashed.mockResolvedValue([
      { id: 'p', kind: 'MEDIA', title: 'foto', thumbnailUrl: 'u', deletedAt: t1 },
      { id: 'n', kind: 'NOTE', title: 'nota', thumbnailUrl: null, deletedAt: t2 },
    ]);
    folders.listTrashed.mockResolvedValue([{ id: 'f', name: 'Bocetos', deletedAt: t3 }]);

    const result = await service.list('user-1');

    expect(result.retentionDays).toBe(30);
    expect(result.items.map((i) => [i.type, i.id])).toEqual([
      ['NOTE', 'n'],
      ['FOLDER', 'f'],
      ['POST', 'p'],
    ]);
    expect(result.items[2].purgeAt.getTime()).toBe(t1.getTime() + 30 * DAY);
  });

  it('delega restaurar y borrar definitivo pasando el dueño', async () => {
    await service.restorePost('user-1', 'p');
    await service.restoreFolder('user-1', 'f');
    await service.purgePost('user-1', 'p');
    await service.purgeFolder('user-1', 'f');
    expect(posts.restore).toHaveBeenCalledWith('p', 'user-1');
    expect(folders.restore).toHaveBeenCalledWith('f', 'user-1');
    expect(posts.purgeOwned).toHaveBeenCalledWith('p', 'user-1');
    expect(folders.purgeOwned).toHaveBeenCalledWith('f', 'user-1');
  });

  it('purgeExpired corta a 30 días: publicaciones antes que carpetas', async () => {
    const now = new Date('2026-12-31T00:00:00Z');
    const order: string[] = [];
    posts.purgeExpired.mockImplementation(async () => (order.push('posts'), 2));
    folders.purgeExpired.mockImplementation(async () => (order.push('folders'), 1));

    const result = await service.purgeExpired(now);

    expect(result).toEqual({ posts: 2, folders: 1 });
    expect(order).toEqual(['posts', 'folders']);
    const cutoff = posts.purgeExpired.mock.calls[0][0] as Date;
    expect(cutoff.getTime()).toBe(now.getTime() - 30 * DAY);
  });
});
