import { FileType, NotificationItem, NotificationType, PostKind } from '@prisma/client';
import { PostsService } from '../../posts/posts.service';
import { UsersService } from '../../users/users.service';
import { NotificationHydrator } from './notification-hydrator';

const ME = 'me-1';

function item(over: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: 'n-1',
    recipientId: ME,
    actorId: 'ada-1',
    type: NotificationType.LIKE,
    postId: 'post-1',
    commentId: null,
    refId: null,
    preview: null,
    dedupeKey: 'k',
    readAt: null,
    createdAt: new Date('2026-12-12T10:00:00.000Z'),
    ...over,
  };
}

const post = (over: Record<string, unknown> = {}) => ({
  id: 'post-1',
  kind: PostKind.MEDIA,
  author: { id: ME },
  media: [
    { type: FileType.VIDEO, url: 'https://s3/video' },
    { type: FileType.IMAGE, url: 'https://s3/img' },
  ],
  ...over,
});

describe('NotificationHydrator', () => {
  let hydrator: NotificationHydrator;
  let users: {
    filterActiveUserIds: jest.Mock;
    getPublicViewsByIds: jest.Mock;
    canViewContentOf: jest.Mock;
  };
  let posts: { findManyByIdsForViewer: jest.Mock };

  beforeEach(() => {
    users = {
      filterActiveUserIds: jest.fn(async (ids: string[]) => new Set(ids)),
      getPublicViewsByIds: jest.fn(
        async (ids: string[]) => new Map(ids.map((id) => [id, { id, username: id }])),
      ),
      canViewContentOf: jest.fn().mockResolvedValue(true),
    };
    posts = {
      findManyByIdsForViewer: jest.fn(async () => new Map([['post-1', post()]])),
    };
    hydrator = new NotificationHydrator(
      users as unknown as UsersService,
      posts as unknown as PostsService,
    );
  });

  it('arma actor y miniatura (primera imagen, no el video)', async () => {
    const [out] = await hydrator.hydrate(ME, [item()]);
    expect(out.actor).toMatchObject({ id: 'ada-1' });
    expect(out.post).toEqual({
      id: 'post-1',
      kind: PostKind.MEDIA,
      thumbnailUrl: 'https://s3/img',
      title: null,
    });
  });

  it('una nota usa su portada y su título', async () => {
    posts.findManyByIdsForViewer.mockResolvedValue(
      new Map([
        [
          'post-1',
          post({
            kind: PostKind.NOTE,
            media: undefined,
            cover: { url: 'https://s3/c' },
            title: 'T',
          }),
        ],
      ]),
    );
    const [out] = await hydrator.hydrate(ME, [item()]);
    expect(out.post).toMatchObject({ thumbnailUrl: 'https://s3/c', title: 'T' });
  });

  it('los avisos de follow no necesitan post', async () => {
    const [out] = await hydrator.hydrate(ME, [
      item({ type: NotificationType.FOLLOW, postId: null }),
    ]);
    expect(out.post).toBeNull();
  });

  it('omite avisos de actores suspendidos o baneados', async () => {
    users.filterActiveUserIds.mockImplementation(
      async (ids: string[]) => new Set(ids.filter((id) => id !== 'ada-1')),
    );
    await expect(hydrator.hydrate(ME, [item()])).resolves.toEqual([]);
  });

  it('omite avisos de publicaciones borradas', async () => {
    posts.findManyByIdsForViewer.mockResolvedValue(new Map());
    await expect(hydrator.hydrate(ME, [item()])).resolves.toEqual([]);
  });

  it('omite avisos de contenido que el destinatario ya no puede ver', async () => {
    posts.findManyByIdsForViewer.mockResolvedValue(
      new Map([['post-1', post({ author: { id: 'priv-1' } })]]),
    );
    users.canViewContentOf.mockResolvedValue(false);
    await expect(hydrator.hydrate(ME, [item()])).resolves.toEqual([]);
    expect(users.canViewContentOf).toHaveBeenCalledWith('priv-1', ME);
  });

  it('omite avisos cuyo autor del post está suspendido', async () => {
    users.filterActiveUserIds.mockImplementation(
      async (ids: string[]) => new Set(ids.filter((id) => id !== ME)),
    );
    await expect(hydrator.hydrate(ME, [item()])).resolves.toEqual([]);
  });

  it('una lista vacía no consulta nada', async () => {
    await expect(hydrator.hydrate(ME, [])).resolves.toEqual([]);
    expect(users.filterActiveUserIds).not.toHaveBeenCalled();
  });
});
