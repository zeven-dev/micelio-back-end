import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { ModerationAction, ReportStatus, ReportTargetType, Role } from '@prisma/client';
import { ModerationService } from './moderation.service';

const ADMIN = { id: 'admin-1', email: 'a@x.co', role: Role.ADMIN };
const SUPPORT = { id: 'sup-1', email: 's@x.co', role: Role.SUPPORT };

describe('ModerationService', () => {
  let service: ModerationService;
  let reports: Record<string, jest.Mock>;
  let posts: Record<string, jest.Mock>;
  let interactions: Record<string, jest.Mock>;
  let chat: Record<string, jest.Mock>;
  let accounts: Record<string, jest.Mock>;
  let admin: Record<string, jest.Mock>;
  let events: { emit: jest.Mock };
  let prisma: { report: { updateMany: jest.Mock }; user: { findUnique: jest.Mock } };

  const report = (over: Record<string, unknown> = {}) => ({
    id: 'r1',
    reporterId: 'rep-1',
    targetType: ReportTargetType.POST,
    targetId: 'post-1',
    targetOwnerId: 'owner-1',
    status: ReportStatus.OPEN,
    reason: 'SPAM',
    details: null,
    snapshot: {},
    action: null,
    createdAt: new Date(),
    ...over,
  });

  beforeEach(() => {
    reports = {
      getOrFail: jest.fn().mockResolvedValue(report()),
      close: jest.fn().mockResolvedValue(undefined),
      closeSiblings: jest.fn().mockResolvedValue([]),
      toAdminDtos: jest.fn().mockResolvedValue([{ id: 'r1' }]),
      list: jest.fn(),
    };
    posts = {
      findModerationRef: jest.fn().mockResolvedValue({ id: 'post-1', hiddenAt: null }),
      setHidden: jest.fn().mockResolvedValue(undefined),
      findOneForModeration: jest.fn().mockResolvedValue({ id: 'post-1' }),
    };
    interactions = {
      findCommentModerationRef: jest.fn().mockResolvedValue({ id: 'c1' }),
      setCommentHidden: jest.fn(),
    };
    chat = { findMessageModerationRef: jest.fn(), setMessageHidden: jest.fn() };
    accounts = {
      getAdminRow: jest
        .fn()
        .mockResolvedValue({ id: 'owner-1', role: Role.USER, status: 'ACTIVE' }),
      ban: jest.fn().mockResolvedValue(undefined),
      unban: jest.fn().mockResolvedValue(undefined),
    };
    admin = {
      recordAction: jest.fn().mockResolvedValue(undefined),
      suspend: jest.fn().mockResolvedValue({}),
    };
    events = { emit: jest.fn() };
    prisma = {
      report: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      user: { findUnique: jest.fn().mockResolvedValue({ role: Role.USER }) },
    };
    service = new ModerationService(
      prisma as never,
      reports as never,
      posts as never,
      interactions as never,
      chat as never,
      accounts as never,
      admin as never,
      { get: jest.fn() } as never,
      events as never,
    );
  });

  it('SUPPORT puede descartar y advertir', async () => {
    await service.resolve(SUPPORT, 'r1', { action: ModerationAction.DISMISS });
    await service.resolve(SUPPORT, 'r1', { action: ModerationAction.WARN, userMessage: 'ojo' });
    expect(events.emit).toHaveBeenCalledWith(
      'moderation.notice',
      expect.objectContaining({ recipientId: 'owner-1', kind: 'WARNING' }),
    );
  });

  it.each([ModerationAction.HIDE, ModerationAction.SUSPEND, ModerationAction.BAN])(
    'SUPPORT NO puede %s y no se toca nada',
    async (action) => {
      await expect(
        service.resolve(SUPPORT, 'r1', { action, until: new Date(Date.now() + 1e8) }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(reports.close).not.toHaveBeenCalled();
      expect(posts.setHidden).not.toHaveBeenCalled();
      expect(admin.suspend).not.toHaveBeenCalled();
      expect(accounts.ban).not.toHaveBeenCalled();
    },
  );

  it('nadie resuelve un reporte sobre sí mismo o hecho por él (ni descartar)', async () => {
    reports.getOrFail.mockResolvedValue(report({ targetOwnerId: SUPPORT.id }));
    await expect(
      service.resolve(SUPPORT, 'r1', { action: ModerationAction.DISMISS }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    reports.getOrFail.mockResolvedValue(report({ reporterId: ADMIN.id }));
    await expect(
      service.resolve(ADMIN, 'r1', { action: ModerationAction.DISMISS }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(reports.close).not.toHaveBeenCalled();
  });

  it('no se advierte ni se oculta a un ADMIN; descartar sí', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: Role.ADMIN });
    await expect(
      service.resolve(SUPPORT, 'r1', { action: ModerationAction.WARN, userMessage: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.resolve(ADMIN, 'r1', { action: ModerationAction.HIDE, userMessage: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await service.resolve(SUPPORT, 'r1', { action: ModerationAction.DISMISS });
    expect(reports.close).toHaveBeenCalledTimes(1);
  });

  it('ocultar: oculta el post, avisa al autor, audita y avisa al reportero', async () => {
    await service.resolve(ADMIN, 'r1', {
      action: ModerationAction.HIDE,
      userMessage: 'contenido no permitido',
    });
    expect(posts.setHidden).toHaveBeenCalledWith('post-1', 'contenido no permitido');
    expect(events.emit).toHaveBeenCalledWith(
      'moderation.notice',
      expect.objectContaining({ kind: 'CONTENT_HIDDEN', recipientId: 'owner-1', postId: 'post-1' }),
    );
    expect(events.emit).toHaveBeenCalledWith(
      'report.resolved',
      expect.objectContaining({ reporterId: 'rep-1', actioned: true }),
    );
    const actions = admin.recordAction.mock.calls.map((c) => c[1]);
    expect(actions).toEqual(expect.arrayContaining(['CONTENT_HIDDEN', 'REPORT_RESOLVED']));
  });

  it('descartar avisa al reportero con actioned=false y no toca el contenido', async () => {
    await service.resolve(ADMIN, 'r1', { action: ModerationAction.DISMISS });
    expect(posts.setHidden).not.toHaveBeenCalled();
    expect(events.emit).toHaveBeenCalledWith(
      'report.resolved',
      expect.objectContaining({ actioned: false }),
    );
  });

  it('un reporte ya resuelto da 409 sin ejecutar nada', async () => {
    reports.getOrFail.mockResolvedValue(report({ status: ReportStatus.DISMISSED }));
    await expect(
      service.resolve(ADMIN, 'r1', { action: ModerationAction.HIDE }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(posts.setHidden).not.toHaveBeenCalled();
  });

  it('si la medida falla, el reporte vuelve a la cola', async () => {
    posts.setHidden.mockRejectedValue(new Error('boom'));
    await expect(service.resolve(ADMIN, 'r1', { action: ModerationAction.HIDE })).rejects.toThrow(
      'boom',
    );
    expect(prisma.report.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: ReportStatus.OPEN }) }),
    );
  });

  it('no se oculta una cuenta (USER) por reporte', async () => {
    reports.getOrFail.mockResolvedValue(report({ targetType: ReportTargetType.USER }));
    await expect(
      service.resolve(ADMIN, 'r1', { action: ModerationAction.HIDE }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('suspender exige fecha futura y usa la regla de la etapa 1', async () => {
    await expect(
      service.resolve(ADMIN, 'r1', { action: ModerationAction.SUSPEND }),
    ).rejects.toBeInstanceOf(BadRequestException);
    const until = new Date(Date.now() + 86_400_000);
    await service.resolve(ADMIN, 'r1', { action: ModerationAction.SUSPEND, until, note: 'x' });
    expect(admin.suspend).toHaveBeenCalledWith(
      'admin-1',
      'owner-1',
      expect.objectContaining({ until }),
    );
  });

  it('la baja programa el desmonte y no se puede dar a un ADMIN', async () => {
    await service.ban(ADMIN, 'owner-1', 'acoso reiterado');
    const [, , teardownAt] = accounts.ban.mock.calls[0];
    expect(teardownAt.getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    accounts.getAdminRow.mockResolvedValue({ id: 'o2', role: Role.ADMIN, status: 'ACTIVE' });
    await expect(service.ban(ADMIN, 'o2', 'x')).rejects.toBeInstanceOf(ConflictException);
    await expect(service.ban(ADMIN, ADMIN.id, 'x')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('ban y unban son solo ADMIN aunque se llame directo al servicio', async () => {
    await expect(service.ban(SUPPORT, 'owner-1', 'x')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.unban(SUPPORT, 'owner-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(accounts.ban).not.toHaveBeenCalled();
  });

  it('SUPPORT recibe el reporte de chat sin copia del mensaje (canSeeMessages=false)', async () => {
    await service.get(SUPPORT, 'r1');
    expect(reports.toAdminDtos).toHaveBeenCalledWith(
      expect.anything(),
      'sup-1',
      false,
      expect.any(Set),
    );
    await service.get(ADMIN, 'r1');
    expect(reports.toAdminDtos).toHaveBeenLastCalledWith(
      expect.anything(),
      'admin-1',
      true,
      expect.any(Set),
    );
  });
});
