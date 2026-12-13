import { NotificationType } from '@prisma/client';
import { NotificationsListener } from './notifications.listener';
import { NotificationsService } from './notifications.service';

describe('NotificationsListener', () => {
  let listener: NotificationsListener;
  let service: {
    create: jest.Mock;
    removeByDedupeKey: jest.Mock;
    removeFollowNotifications: jest.Mock;
    removeByComments: jest.Mock;
    removeByPost: jest.Mock;
    updatePreview: jest.Mock;
  };

  beforeEach(() => {
    service = {
      create: jest.fn().mockResolvedValue(null),
      removeByDedupeKey: jest.fn().mockResolvedValue(undefined),
      removeFollowNotifications: jest.fn().mockResolvedValue(undefined),
      removeByComments: jest.fn().mockResolvedValue(undefined),
      removeByPost: jest.fn().mockResolvedValue(undefined),
      updatePreview: jest.fn().mockResolvedValue(undefined),
    };
    listener = new NotificationsListener(service as unknown as NotificationsService);
  });

  describe('follow', () => {
    it('un follow normal avisa solo al seguido (FOLLOW)', async () => {
      await listener.onFollowed({ followerId: 'a', followedId: 'b', isFollowBack: false });
      expect(service.create).toHaveBeenCalledTimes(1);
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: 'b', actorId: 'a', type: NotificationType.FOLLOW }),
      );
    });

    it('seguir de vuelta avisa a ambas partes (FOLLOW_BACK al primero, MUTUAL a quien cierra)', async () => {
      await listener.onFollowed({ followerId: 'b', followedId: 'a', isFollowBack: true });
      expect(service.create).toHaveBeenCalledTimes(2);
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'a',
          actorId: 'b',
          type: NotificationType.FOLLOW_BACK,
        }),
      );
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: 'b', actorId: 'a', type: NotificationType.MUTUAL }),
      );
    });

    it('dejar de seguir limpia los avisos del par', async () => {
      await listener.onUnfollowed({ followerId: 'a', followedId: 'b' });
      expect(service.removeFollowNotifications).toHaveBeenCalledWith('a', 'b');
    });
  });

  describe('like', () => {
    it('avisa al autor del post con clave por (post, actor)', async () => {
      await listener.onLiked({ postId: 'p', postAuthorId: 'owner', userId: 'u', tags: [] });
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'owner',
          actorId: 'u',
          type: NotificationType.LIKE,
          postId: 'p',
          dedupeKey: 'like:p:u',
        }),
      );
    });

    it('quitar el like borra el aviso con la misma clave', async () => {
      await listener.onUnliked({ postId: 'p', postAuthorId: 'owner', userId: 'u', tags: [] });
      expect(service.removeByDedupeKey).toHaveBeenCalledWith('owner', 'like:p:u');
    });
  });

  describe('comentarios', () => {
    const base = {
      commentId: 'c',
      postId: 'p',
      postAuthorId: 'owner',
      authorId: 'u',
      body: 'hola',
      tags: [] as string[],
    };

    it('un comentario raíz avisa al dueño del post (COMMENT) con vista previa', async () => {
      await listener.onCommented({ ...base, parentCommentAuthorId: null });
      expect(service.create).toHaveBeenCalledTimes(1);
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'owner',
          type: NotificationType.COMMENT,
          commentId: 'c',
          preview: 'hola',
        }),
      );
    });

    it('una respuesta avisa al autor respondido (REPLY) y al dueño del post (COMMENT)', async () => {
      await listener.onCommented({ ...base, parentCommentAuthorId: 'bob' });
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: 'bob', type: NotificationType.REPLY }),
      );
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: 'owner', type: NotificationType.COMMENT }),
      );
    });

    it('si el dueño del post es el respondido, recibe solo REPLY (nunca dos avisos)', async () => {
      await listener.onCommented({ ...base, parentCommentAuthorId: 'owner' });
      expect(service.create).toHaveBeenCalledTimes(1);
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: 'owner', type: NotificationType.REPLY }),
      );
    });

    it('editar un comentario refresca su vista previa', async () => {
      await listener.onCommentUpdated({ commentId: 'c', body: 'editado' });
      expect(service.updatePreview).toHaveBeenCalledWith('c', 'editado');
    });

    it('responder a tu propio comentario en post ajeno solo avisa al dueño (COMMENT)', async () => {
      await listener.onCommented({ ...base, authorId: 'bob', parentCommentAuthorId: 'bob' });
      expect(service.create).toHaveBeenCalledTimes(2);
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: 'owner', type: NotificationType.COMMENT }),
      );
    });

    it('borrar comentario o post limpia sus avisos', async () => {
      await listener.onCommentDeleted({ commentIds: ['c', 'r'] });
      expect(service.removeByComments).toHaveBeenCalledWith(['c', 'r']);
      await listener.onPostDeleted({ postId: 'p' });
      expect(service.removeByPost).toHaveBeenCalledWith('p');
    });
  });

  it('un fallo al crear el aviso no se propaga al productor del evento', async () => {
    service.create.mockRejectedValue(new Error('db caída'));
    await expect(
      listener.onLiked({ postId: 'p', postAuthorId: 'owner', userId: 'u', tags: [] }),
    ).resolves.toBeUndefined();
  });

  describe('avisos de sistema (admin etapa 2)', () => {
    it('resultado de un reporte: al reportero, sin actor humano ni detalle de la medida', async () => {
      await listener.onReportResolved({ reportId: 'r1', reporterId: 'rep', actioned: true });
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'rep',
          type: NotificationType.REPORT_UPDATE,
          refId: 'r1',
          actorId: '00000000-0000-0000-0000-000000000000',
          preview: 'ACTIONED',
        }),
      );
    });

    it('contenido oculto y advertencia van al dueño con su propio dedupeKey', async () => {
      await listener.onModerationNotice({
        recipientId: 'owner',
        kind: 'CONTENT_HIDDEN',
        reportId: 'r1',
        postId: 'p1',
      });
      await listener.onModerationNotice({ recipientId: 'owner', kind: 'WARNING', reportId: 'r1' });
      const calls = service.create.mock.calls.map((c) => c[0]);
      expect(calls[0]).toMatchObject({ type: NotificationType.CONTENT_HIDDEN, postId: 'p1' });
      expect(calls[1]).toMatchObject({ type: NotificationType.MODERATION_WARNING });
      expect(calls[0].dedupeKey).not.toBe(calls[1].dedupeKey);
    });

    it('respuesta y cierre de ticket avisan al usuario dueño del ticket', async () => {
      await listener.onTicketReplied({
        ticketId: 't1',
        userId: 'u1',
        messageId: 'm1',
        preview: 'hola',
      });
      await listener.onTicketClosed({ ticketId: 't1', userId: 'u1' });
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'u1',
          type: NotificationType.TICKET_REPLY,
          refId: 't1',
        }),
      );
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: 'u1', type: NotificationType.TICKET_CLOSED }),
      );
    });
  });
});
