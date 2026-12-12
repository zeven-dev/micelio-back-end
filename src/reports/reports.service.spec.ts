import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ReportReason, ReportTargetType } from '@prisma/client';
import { REPORTS_PER_DAY, ReportsService } from './reports.service';

describe('ReportsService.create', () => {
  let service: ReportsService;
  let prisma: { report: { count: jest.Mock; create: jest.Mock } };
  let users: { findById: jest.Mock };
  let posts: { getReportableSnapshot: jest.Mock };
  let interactions: { getReportableComment: jest.Mock };
  let chat: { getReportableMessage: jest.Mock };

  const dto = (over: Record<string, unknown> = {}) => ({
    targetType: ReportTargetType.POST,
    targetId: 'p1',
    reason: ReportReason.SPAM,
    ...over,
  });

  beforeEach(() => {
    prisma = {
      report: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue({ id: 'r1', status: 'OPEN', createdAt: new Date() }),
      },
    };
    users = { findById: jest.fn() };
    posts = {
      getReportableSnapshot: jest
        .fn()
        .mockResolvedValue({ authorId: 'author', snapshot: { a: 1 } }),
    };
    interactions = {
      getReportableComment: jest
        .fn()
        .mockResolvedValue({ authorId: 'author', postId: 'p1', body: 'hola' }),
    };
    chat = {
      getReportableMessage: jest.fn().mockResolvedValue({
        senderId: 'peer',
        conversationId: 'c1',
        snapshot: { message: {}, context: [] },
      }),
    };
    service = new ReportsService(
      prisma as never,
      users as never,
      posts as never,
      interactions as never,
      chat as never,
    );
  });

  it('reporta un post y guarda dueño y copia', async () => {
    await service.create('me', dto({ details: ' mucho spam ' }) as never);
    expect(prisma.report.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        reporterId: 'me',
        targetOwnerId: 'author',
        details: 'mucho spam',
        snapshot: { a: 1 },
      }),
    });
  });

  it('no se puede reportar contenido propio', async () => {
    await expect(service.create('author', dto() as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.report.create).not.toHaveBeenCalled();
  });

  it('un duplicado (índice único) responde 409', async () => {
    prisma.report.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }),
    );
    await expect(service.create('me', dto() as never)).rejects.toBeInstanceOf(ConflictException);
  });

  it('el tope diario responde 429 antes de validar nada', async () => {
    prisma.report.count.mockResolvedValue(REPORTS_PER_DAY);
    await expect(service.create('me', dto() as never)).rejects.toMatchObject({
      status: 429,
    } as Partial<HttpException>);
    expect(posts.getReportableSnapshot).not.toHaveBeenCalled();
  });

  it('un mensaje de chat se valida por el chat (participante) y guarda al remitente', async () => {
    await service.create(
      'me',
      dto({ targetType: ReportTargetType.MESSAGE, targetId: 'm1' }) as never,
    );
    expect(chat.getReportableMessage).toHaveBeenCalledWith('m1', 'me');
    expect(prisma.report.create.mock.calls[0][0].data.targetOwnerId).toBe('peer');
  });

  it('un usuario dado de baja o inexistente no se reporta', async () => {
    users.findById.mockResolvedValue(null);
    await expect(
      service.create('me', dto({ targetType: ReportTargetType.USER, targetId: 'u9' }) as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('el comentario ajeno se reporta por su servicio', async () => {
    await service.create(
      'me',
      dto({ targetType: ReportTargetType.COMMENT, targetId: 'c1' }) as never,
    );
    expect(interactions.getReportableComment).toHaveBeenCalledWith('c1', 'me');
  });
});
