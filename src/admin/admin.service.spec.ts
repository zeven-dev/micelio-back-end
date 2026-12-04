import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { UserAccountsService } from '../users/user-accounts.service';
import { UsersService } from '../users/users.service';
import { AdminService } from './admin.service';

describe('AdminService', () => {
  let service: AdminService;
  let prisma: { adminAuditLog: { create: jest.Mock; findMany: jest.Mock } };
  let accounts: Record<string, jest.Mock>;

  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 'target',
    username: 'ada',
    role: 'USER',
    status: 'ACTIVE',
    suspendedUntil: null,
    accountType: null,
    ...overrides,
  });

  beforeEach(() => {
    prisma = {
      adminAuditLog: {
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    accounts = {
      getAdminRow: jest.fn().mockResolvedValue(row()),
      getProfileExtras: jest.fn().mockResolvedValue({ bio: null, isPublic: false }),
      getActiveVerification: jest.fn().mockResolvedValue(null),
      setRole: jest.fn(),
      suspend: jest.fn(),
      reactivate: jest.fn(),
      countActiveAdmins: jest.fn().mockResolvedValue(2),
      grantVerification: jest.fn(),
      revokeVerification: jest.fn().mockResolvedValue(1),
      resolveAccountTypeRequest: jest.fn().mockResolvedValue('TEACHER'),
      usernamesByIds: jest.fn().mockResolvedValue(new Map([['admin', 'root']])),
    };
    const users = { getPublicViewsByIds: jest.fn().mockResolvedValue(new Map()) };
    service = new AdminService(
      prisma as unknown as PrismaService,
      users as unknown as UsersService,
      accounts as unknown as UserAccountsService,
    );
  });

  const auditOf = () => prisma.adminAuditLog.create.mock.calls[0][0].data;

  it('changes a role and audits from/to', async () => {
    await service.changeRole('admin', 'target', { role: 'SUPPORT', reason: 'equipo' });
    expect(accounts.setRole).toHaveBeenCalledWith('target', 'SUPPORT');
    expect(auditOf()).toMatchObject({
      actorId: 'admin',
      action: 'USER_ROLE_CHANGED',
      targetType: 'USER',
      targetId: 'target',
      reason: 'equipo',
      metadata: { from: 'USER', to: 'SUPPORT' },
    });
  });

  it('does nothing (and audits nothing) when the role is the same', async () => {
    await service.changeRole('admin', 'target', { role: 'USER' });
    expect(accounts.setRole).not.toHaveBeenCalled();
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();
  });

  it('never acts on the admin itself', async () => {
    await expect(service.changeRole('admin', 'admin', { role: 'USER' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.suspend('admin', 'admin', { until: new Date(), reason: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses to demote the last active admin', async () => {
    accounts.getAdminRow.mockResolvedValue(row({ role: 'ADMIN' }));
    accounts.countActiveAdmins.mockResolvedValue(1);
    await expect(service.changeRole('admin', 'target', { role: 'USER' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('suspends and audits the end date', async () => {
    const until = new Date(Date.now() + 60_000);
    await service.suspend('admin', 'target', { until, reason: 'spam' });
    expect(accounts.suspend).toHaveBeenCalledWith('target', until, 'spam');
    expect(auditOf()).toMatchObject({
      action: 'USER_SUSPENDED',
      metadata: { until: until.toISOString() },
    });
  });

  it('409 when reactivating an account that is not suspended', async () => {
    await expect(service.reactivate('admin', 'target')).rejects.toBeInstanceOf(ConflictException);
  });

  it('404 when revoking a verification that does not exist', async () => {
    accounts.revokeVerification.mockResolvedValue(0);
    await expect(service.revokeVerification('admin', 'target')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();
  });

  it('audits an approved account type with the previous one', async () => {
    accounts.getAdminRow.mockResolvedValue(row({ accountType: 'STUDENT' }));
    await service.resolveAccountTypeRequest('admin', 'target', true);
    expect(auditOf()).toMatchObject({
      action: 'ACCOUNT_TYPE_APPROVED',
      metadata: { requested: 'TEACHER', previous: 'STUDENT' },
    });
  });

  it('lists the audit with actor and target usernames', async () => {
    prisma.adminAuditLog.findMany.mockResolvedValue([
      {
        id: 'a1',
        actorId: 'admin',
        action: 'USER_SUSPENDED',
        targetType: 'USER',
        targetId: 'gone',
        reason: null,
        metadata: null,
        createdAt: new Date(),
      },
    ]);
    const page = await service.listAudit({});
    expect(page.items[0]).toMatchObject({ actorUsername: 'root', targetUsername: null });
    expect(page.nextCursor).toBeNull();
  });
});
