import { NotFoundException } from '@nestjs/common';
import { NotificationType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationHydrator } from './adapters/notification-hydrator';
import { NotificationChannel } from './channels/notification-channel';
import { NotificationsService, toPreview } from './notifications.service';

const ME = 'me-1';
const ADA = 'ada-1';

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'n-1',
    recipientId: ME,
    actorId: ADA,
    type: NotificationType.LIKE,
    postId: 'post-1',
    commentId: null,
    preview: null,
    dedupeKey: 'like:post-1:ada-1',
    readAt: null,
    createdAt: new Date('2026-12-12T10:00:00.000Z'),
    ...over,
  };
}

describe('NotificationsService', () => {
  let service: NotificationsService;
  let prisma: {
    notificationItem: {
      create: jest.Mock;
      findMany: jest.Mock;
      findFirst: jest.Mock;
      count: jest.Mock;
      updateMany: jest.Mock;
      deleteMany: jest.Mock;
    };
  };
  let hydrator: { hydrate: jest.Mock };
  let channel: { deliver: jest.Mock };

  beforeEach(() => {
    prisma = {
      notificationItem: {
        create: jest.fn(async (args: { data: Record<string, unknown> }) => row(args.data)),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    hydrator = { hydrate: jest.fn(async (_r: string, rows: unknown[]) => rows) };
    channel = { deliver: jest.fn().mockResolvedValue(undefined) };
    service = new NotificationsService(
      prisma as unknown as PrismaService,
      hydrator as unknown as NotificationHydrator,
      [channel as NotificationChannel],
    );
  });

  describe('create', () => {
    const input = {
      recipientId: ME,
      actorId: ADA,
      type: NotificationType.LIKE,
      dedupeKey: 'like:post-1:ada-1',
      postId: 'post-1',
    };

    it('crea el aviso y lo entrega a los canales', async () => {
      const created = await service.create(input);
      expect(created).not.toBeNull();
      expect(prisma.notificationItem.create).toHaveBeenCalledTimes(1);
      expect(channel.deliver).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: ME, actorId: ADA, type: NotificationType.LIKE }),
      );
    });

    it('no notifica a uno mismo', async () => {
      await expect(service.create({ ...input, actorId: ME })).resolves.toBeNull();
      expect(prisma.notificationItem.create).not.toHaveBeenCalled();
    });

    it('un hecho repetido (índice único) es un no-op y no vuelve a entregar', async () => {
      prisma.notificationItem.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }),
      );
      await expect(service.create(input)).resolves.toBeNull();
      expect(channel.deliver).not.toHaveBeenCalled();
    });

    it('un error distinto de duplicado se propaga', async () => {
      prisma.notificationItem.create.mockRejectedValue(new Error('db caída'));
      await expect(service.create(input)).rejects.toThrow('db caída');
    });

    it('un canal que falla no impide crear el aviso', async () => {
      channel.deliver.mockRejectedValue(new Error('push caído'));
      await expect(service.create(input)).resolves.not.toBeNull();
    });
  });

  describe('borrado', () => {
    it('quitar like borra por destinatario y clave', async () => {
      await service.removeByDedupeKey(ME, 'like:post-1:ada-1');
      expect(prisma.notificationItem.deleteMany).toHaveBeenCalledWith({
        where: { recipientId: ME, dedupeKey: 'like:post-1:ada-1' },
      });
    });

    it('dejar de seguir borra FOLLOW/FOLLOW_BACK del seguido y MUTUAL del seguidor', async () => {
      await service.removeFollowNotifications('f-1', 't-1');
      expect(prisma.notificationItem.deleteMany).toHaveBeenCalledWith({
        where: {
          OR: [
            {
              recipientId: 't-1',
              actorId: 'f-1',
              type: {
                in: [
                  NotificationType.FOLLOW,
                  NotificationType.FOLLOW_BACK,
                  NotificationType.MUTUAL,
                ],
              },
            },
            { recipientId: 'f-1', actorId: 't-1', type: NotificationType.MUTUAL },
          ],
        },
      });
    });

    it('borrar comentarios y posts limpia por referencia; sin ids no consulta', async () => {
      await service.removeByComments([]);
      expect(prisma.notificationItem.deleteMany).not.toHaveBeenCalled();
      await service.removeByComments(['c1', 'c2']);
      expect(prisma.notificationItem.deleteMany).toHaveBeenCalledWith({
        where: { commentId: { in: ['c1', 'c2'] } },
      });
      await service.removeByPost('post-1');
      expect(prisma.notificationItem.deleteMany).toHaveBeenLastCalledWith({
        where: { postId: 'post-1' },
      });
    });
  });

  describe('list', () => {
    it('pagina por cursor (createdAt desc, id desc) y entrega nextCursor', async () => {
      const rows = [row({ id: 'n-3' }), row({ id: 'n-2' }), row({ id: 'n-1' })];
      prisma.notificationItem.findMany.mockResolvedValue(rows);

      const page = await service.list(ME, { limit: 2 });

      expect(prisma.notificationItem.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { recipientId: ME },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 3,
        }),
      );
      expect(hydrator.hydrate).toHaveBeenCalledWith(ME, rows.slice(0, 2));
      expect(page.nextCursor).not.toBeNull();

      await service.list(ME, { limit: 2, cursor: page.nextCursor! });
      const second = prisma.notificationItem.findMany.mock.calls[1][0];
      expect(second.where.recipientId).toBe(ME);
      expect(second.where.OR).toHaveLength(2);
    });

    it('rellena la página cuando el hidratador descarta filas', async () => {
      const rows = (ids: string[]) => ids.map((id) => row({ id }));
      prisma.notificationItem.findMany
        .mockResolvedValueOnce(rows(['n-4', 'n-3', 'n-2'])) // want 2 → hasMore
        .mockResolvedValueOnce(rows(['n-2'])); // resto
      hydrator.hydrate
        .mockResolvedValueOnce([]) // todo filtrado
        .mockImplementationOnce(async (_r: string, r: unknown[]) => r);

      const page = await service.list(ME, { limit: 2 });

      expect(prisma.notificationItem.findMany).toHaveBeenCalledTimes(2);
      expect(page.items).toHaveLength(1);
      expect(page.nextCursor).toBeNull();
    });

    it('cursor inválido es 400', async () => {
      await expect(service.list(ME, { cursor: 'basura' })).rejects.toThrow();
    });

    it('sin más páginas, nextCursor es null', async () => {
      prisma.notificationItem.findMany.mockResolvedValue([row()]);
      const page = await service.list(ME, { limit: 20 });
      expect(page.nextCursor).toBeNull();
    });

    it('solo lee avisos del usuario autenticado', async () => {
      await service.list(ME, {});
      expect(prisma.notificationItem.findMany.mock.calls[0][0].where.recipientId).toBe(ME);
    });
  });

  describe('lectura', () => {
    it('cuenta solo las no leídas del usuario', async () => {
      prisma.notificationItem.count.mockResolvedValue(4);
      await expect(service.unreadCount(ME)).resolves.toBe(4);
      expect(prisma.notificationItem.count).toHaveBeenCalledWith({
        where: { recipientId: ME, readAt: null },
      });
    });

    it('marcar todas devuelve cuántas cambiaron', async () => {
      prisma.notificationItem.updateMany.mockResolvedValue({ count: 3 });
      await expect(service.markAllRead(ME)).resolves.toEqual({ updated: 3 });
      expect(prisma.notificationItem.updateMany).toHaveBeenCalledWith({
        where: { recipientId: ME, readAt: null },
        data: { readAt: expect.any(Date) },
      });
    });

    it('marcar una ajena o inexistente es 404', async () => {
      prisma.notificationItem.findFirst.mockResolvedValue(null);
      await expect(service.markRead(ME, 'n-9')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.notificationItem.findFirst).toHaveBeenCalledWith({
        where: { id: 'n-9', recipientId: ME },
      });
      expect(prisma.notificationItem.updateMany).not.toHaveBeenCalled();
    });

    it('marcar una ya leída es idempotente y conserva su fecha', async () => {
      const readAt = new Date('2026-12-12T09:00:00.000Z');
      prisma.notificationItem.findFirst.mockResolvedValue(row({ readAt }));
      await expect(service.markRead(ME, 'n-1')).resolves.toEqual({ id: 'n-1', readAt });
      expect(prisma.notificationItem.updateMany).not.toHaveBeenCalled();
    });

    it('marcar una no leída la actualiza', async () => {
      prisma.notificationItem.findFirst.mockResolvedValue(row());
      const result = await service.markRead(ME, 'n-1');
      expect(result.readAt).toBeInstanceOf(Date);
      expect(prisma.notificationItem.updateMany).toHaveBeenCalledWith({
        where: { id: 'n-1', recipientId: ME, readAt: null },
        data: { readAt: result.readAt },
      });
    });
  });

  it('editar un comentario actualiza la vista previa de sus avisos', async () => {
    await service.updatePreview('c-1', '  nuevo   texto ');
    expect(prisma.notificationItem.updateMany).toHaveBeenCalledWith({
      where: { commentId: 'c-1' },
      data: { preview: 'nuevo texto' },
    });
  });

  describe('toPreview', () => {
    it('aplana espacios y recorta con elipsis', () => {
      expect(toPreview('  hola \n  mundo ')).toBe('hola mundo');
      const long = toPreview('a'.repeat(300));
      expect(long).toHaveLength(140);
      expect(long.endsWith('…')).toBe(true);
    });
  });
});
