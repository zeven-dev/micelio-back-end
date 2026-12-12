import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { AccountClosureService } from './account-closure.service';

const DAY = 24 * 60 * 60 * 1000;

describe('AccountClosureService', () => {
  let service: AccountClosureService;
  let prisma: {
    user: {
      findUniqueOrThrow: jest.Mock;
      update: jest.Mock;
      findMany: jest.Mock;
      delete: jest.Mock;
    };
  };
  let storage: { deleteByPrefix: jest.Mock };
  let events: { emit: jest.Mock };

  beforeEach(() => {
    prisma = {
      user: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ role: 'USER' }),
        update: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([]),
        delete: jest.fn().mockResolvedValue({}),
      },
    };
    storage = { deleteByPrefix: jest.fn().mockResolvedValue(3) };
    events = { emit: jest.fn() };
    service = new AccountClosureService(
      prisma as unknown as PrismaService,
      { get: jest.fn(() => 30) } as unknown as ConfigService,
      events as unknown as EventEmitter2,
      storage as unknown as StorageService,
    );
  });

  it('close: pasa a CLOSED con la fecha de borrado y cierra las sesiones', async () => {
    const now = new Date('2026-12-12T00:00:00Z');
    const scheduled = await service.close('u1', now);

    expect(scheduled.getTime()).toBe(now.getTime() + 30 * DAY);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: {
        status: 'CLOSED',
        deletionScheduledAt: scheduled,
        suspendedUntil: null,
        statusReason: null,
        tokenVersion: { increment: 1 },
      },
    });
  });

  it('close: admin y soporte no pueden cerrar su cuenta desde aquí', async () => {
    for (const role of ['ADMIN', 'SUPPORT']) {
      prisma.user.findUniqueOrThrow.mockResolvedValue({ role });
      await expect(service.close('u1')).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('reactivate: vuelve a ACTIVE y borra la fecha', async () => {
    await service.reactivate('u1');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { status: 'ACTIVE', deletionScheduledAt: null },
    });
  });

  it('isWithinGrace: solo con fecha futura', () => {
    const now = new Date('2026-12-12T00:00:00Z');
    expect(service.isWithinGrace({ deletionScheduledAt: new Date(now.getTime() + 1) }, now)).toBe(
      true,
    );
    expect(service.isWithinGrace({ deletionScheduledAt: new Date(now.getTime()) }, now)).toBe(
      false,
    );
    expect(service.isWithinGrace({ deletionScheduledAt: null }, now)).toBe(false);
  });

  describe('purgeDue', () => {
    it('solo busca CLOSED USER con la fecha vencida', async () => {
      const now = new Date('2027-01-20T00:00:00Z');
      await service.purgeDue(now);
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: 'CLOSED', deletionScheduledAt: { lte: now }, role: 'USER' },
        }),
      );
    });

    it('borra primero S3 y luego la fila, y emite user.deleted', async () => {
      prisma.user.findMany.mockResolvedValue([{ id: 'u1' }]);
      const order: string[] = [];
      storage.deleteByPrefix.mockImplementation(async () => (order.push('s3'), 1));
      prisma.user.delete.mockImplementation(async () => (order.push('db'), {}));

      expect(await service.purgeDue()).toBe(1);
      expect(order).toEqual(['s3', 'db']);
      expect(storage.deleteByPrefix).toHaveBeenCalledWith('users/u1/');
      expect(events.emit).toHaveBeenCalledWith('user.deleted', { userId: 'u1' });
    });

    it('si S3 falla no borra la fila (reintenta mañana) y sigue con las demás', async () => {
      prisma.user.findMany.mockResolvedValue([{ id: 'u1' }, { id: 'u2' }]);
      storage.deleteByPrefix.mockRejectedValueOnce(new Error('s3 down')).mockResolvedValue(1);

      expect(await service.purgeDue()).toBe(1);
      expect(prisma.user.delete).toHaveBeenCalledTimes(1);
      expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 'u2' } });
    });
  });
});
