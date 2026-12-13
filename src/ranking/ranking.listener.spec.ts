import { Logger } from '@nestjs/common';
import { AffinityWriter } from './affinity-writer.service';
import { RankingListener } from './ranking.listener';

const NOW = new Date('2026-12-13T12:00:00.000Z');

describe('RankingListener', () => {
  let writer: { applyAuthorDelta: jest.Mock; applyTagDeltas: jest.Mock };
  let listener: RankingListener;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    writer = {
      applyAuthorDelta: jest.fn().mockResolvedValue(undefined),
      applyTagDeltas: jest.fn().mockResolvedValue(undefined),
    };
    listener = new RankingListener(writer as unknown as AffinityWriter);
  });

  afterEach(() => jest.useRealTimers());

  const base = { postId: 'p', postAuthorId: 'author', userId: 'viewer', tags: ['arte', 'foto'] };

  it.each([
    ['like', () => listener.onLiked(base), 1],
    ['quitar like', () => listener.onUnliked(base), -1],
    ['guardar', () => listener.onSaved(base), 3],
    ['quitar guardado', () => listener.onUnsaved(base), -3],
    ['compartir', () => listener.onShared({ ...base, conversationId: 'c' }), 2],
  ])('%s aplica el delta al autor y a las etiquetas', async (_name, run, delta) => {
    await run();
    expect(writer.applyAuthorDelta).toHaveBeenCalledWith('viewer', 'author', delta, NOW);
    expect(writer.applyTagDeltas).toHaveBeenCalledWith('viewer', ['arte', 'foto'], delta, NOW);
  });

  it('comentar suma +2 al autor del post (no al del comentario padre)', async () => {
    await listener.onCommented({
      commentId: 'c',
      postId: 'p',
      postAuthorId: 'author',
      authorId: 'viewer',
      parentCommentAuthorId: 'other',
      body: 'hola',
      tags: ['arte'],
    });
    expect(writer.applyAuthorDelta).toHaveBeenCalledWith('viewer', 'author', 2, NOW);
    expect(writer.applyTagDeltas).toHaveBeenCalledWith('viewer', ['arte'], 2, NOW);
  });

  it('seguir suma +5 solo a la persona; dejar de seguir resta 5', async () => {
    await listener.onFollowed({ followerId: 'viewer', followedId: 'author', isFollowBack: false });
    expect(writer.applyAuthorDelta).toHaveBeenLastCalledWith('viewer', 'author', 5, NOW);
    await listener.onUnfollowed({ followerId: 'viewer', followedId: 'author' });
    expect(writer.applyAuthorDelta).toHaveBeenLastCalledWith('viewer', 'author', -5, NOW);
    expect(writer.applyTagDeltas).toHaveBeenCalledTimes(2);
    for (const call of writer.applyTagDeltas.mock.calls) expect(call[1]).toEqual([]);
  });

  it('ignora la interacción con lo propio', async () => {
    await listener.onLiked({ ...base, userId: 'author' });
    await listener.onSaved({ ...base, userId: 'author' });
    await listener.onFollowed({ followerId: 'x', followedId: 'x', isFollowBack: false });
    expect(writer.applyAuthorDelta).not.toHaveBeenCalled();
    expect(writer.applyTagDeltas).not.toHaveBeenCalled();
  });

  it('un error de escritura nunca se propaga (queda en el log)', async () => {
    const errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    writer.applyAuthorDelta.mockRejectedValue(new Error('db caída'));
    await expect(listener.onLiked(base)).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('post.liked'));
    expect(writer.applyTagDeltas).not.toHaveBeenCalled();
    errorLog.mockRestore();
  });
});
