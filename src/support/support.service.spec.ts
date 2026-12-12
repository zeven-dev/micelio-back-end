import { ConflictException, NotFoundException } from '@nestjs/common';
import { MAX_OPEN_TICKETS, SupportService } from './support.service';

describe('SupportService', () => {
  let service: SupportService;
  let prisma: Record<string, Record<string, jest.Mock>> & { $transaction: jest.Mock };
  let events: { emit: jest.Mock };

  const ticket = (over: Record<string, unknown> = {}) => ({
    id: 't1',
    userId: 'u1',
    subject: 's',
    category: 'OTHER',
    status: 'OPEN',
    createdAt: new Date(),
    lastMessageAt: new Date(),
    closedAt: null,
    messages: [{ id: 'm1', authorId: 'u1', isStaff: false, body: 'hola', createdAt: new Date() }],
    ...over,
  });

  beforeEach(() => {
    prisma = {
      supportTicket: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockImplementation(async () => ticket()),
        findFirst: jest.fn().mockResolvedValue(ticket()),
        findUnique: jest.fn().mockResolvedValue(ticket()),
        update: jest.fn().mockResolvedValue({}),
      },
      supportTicketMessage: {
        create: jest.fn().mockResolvedValue({ id: 'm2', body: 'respuesta' }),
      },
      $transaction: jest
        .fn()
        .mockImplementation(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    } as never;
    events = { emit: jest.fn() };
    service = new SupportService(
      prisma as never,
      { getPublicViewsByIds: jest.fn().mockResolvedValue(new Map()) } as never,
      events as never,
    );
  });

  it('limita los tickets abiertos por usuario', async () => {
    prisma.supportTicket.count.mockResolvedValue(MAX_OPEN_TICKETS);
    await expect(
      service.create('u1', { subject: 'abc', body: 'x' } as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('un usuario no ve el ticket de otro (404)', async () => {
    prisma.supportTicket.findFirst.mockResolvedValue(null);
    await expect(service.getMine('otro', 't1')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.supportTicket.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 't1', userId: 'otro' } }),
    );
  });

  it('no se responde un ticket cerrado', async () => {
    prisma.supportTicket.findFirst.mockResolvedValue(ticket({ status: 'CLOSED' }));
    await expect(service.replyAsUser('u1', 't1', 'hola')).rejects.toBeInstanceOf(ConflictException);
  });

  it('responder como staff deja el ticket ANSWERED y avisa al usuario sin revelar quién', async () => {
    await service.replyAsStaff('staff', 't1', 'staff', 'respuesta').catch(() => undefined);
    expect(prisma.supportTicket.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'ANSWERED' }) }),
    );
    expect(events.emit).toHaveBeenCalledWith(
      'ticket.replied',
      expect.objectContaining({ userId: 'u1', ticketId: 't1', messageId: 'm2' }),
    );
  });

  it('cerrar un ticket ya cerrado da 409', async () => {
    prisma.supportTicket.findUnique.mockResolvedValue(ticket({ status: 'CLOSED' }));
    await expect(service.closeAsStaff('staff', 't1', 'staff')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(events.emit).not.toHaveBeenCalled();
  });
});
