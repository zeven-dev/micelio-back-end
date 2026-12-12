import { BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { UserAccountsService } from './user-accounts.service';

describe('UserAccountsService', () => {
  let service: UserAccountsService;
  let prisma: {
    user: { findUnique: jest.Mock; findMany: jest.Mock; update: jest.Mock };
    verification: { findMany: jest.Mock; updateMany: jest.Mock; create: jest.Mock };
    $transaction: jest.Mock;
  };

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
      },
      verification: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn().mockResolvedValue({ id: 'v1' }),
      },
      $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    };
    const storage = {
      getSignedDownloadUrl: jest.fn().mockResolvedValue('https://signed.example/a.png'),
      getSignedDownload: jest.fn().mockResolvedValue({
        url: 'https://signed.example/a.png',
        expiresAt: new Date('2099-01-01'),
      }),
    } as unknown as StorageService;
    service = new UserAccountsService(prisma as unknown as PrismaService, storage);
  });

  describe('chooseAccountType', () => {
    it('applies a free type at once and clears any pending request', async () => {
      prisma.user.findUnique.mockResolvedValue({ accountType: null });
      await service.chooseAccountType('u1', 'STUDENT');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { accountType: 'STUDENT', requestedAccountType: null, accountTypeRequestedAt: null },
      });
    });

    it('turns a type that needs approval into a request without changing the current type', async () => {
      prisma.user.findUnique.mockResolvedValue({ accountType: 'STUDENT' });
      await service.chooseAccountType('u1', 'TEACHER');
      const data = prisma.user.update.mock.calls[0][0].data;
      expect(data.requestedAccountType).toBe('TEACHER');
      expect(data.accountTypeRequestedAt).toBeInstanceOf(Date);
      expect(data).not.toHaveProperty('accountType');
    });

    it('re-choosing an already approved type does not open a new request', async () => {
      prisma.user.findUnique.mockResolvedValue({ accountType: 'TEACHER' });
      await service.chooseAccountType('u1', 'TEACHER');
      expect(prisma.user.update.mock.calls[0][0].data).toMatchObject({
        accountType: 'TEACHER',
        requestedAccountType: null,
      });
    });
  });

  describe('resolveAccountTypeRequest', () => {
    it('approving copies the requested type and clears the request', async () => {
      prisma.user.findUnique.mockResolvedValue({ requestedAccountType: 'INSTITUTION' });
      await expect(service.resolveAccountTypeRequest('u1', true)).resolves.toBe('INSTITUTION');
      expect(prisma.user.update.mock.calls[0][0].data).toEqual({
        accountType: 'INSTITUTION',
        requestedAccountType: null,
        accountTypeRequestedAt: null,
      });
    });

    it('rejecting clears the request and keeps the current type', async () => {
      prisma.user.findUnique.mockResolvedValue({ requestedAccountType: 'TEACHER' });
      await service.resolveAccountTypeRequest('u1', false);
      expect(prisma.user.update.mock.calls[0][0].data).not.toHaveProperty('accountType');
    });

    it('409 when there is no pending request', async () => {
      prisma.user.findUnique.mockResolvedValue({ requestedAccountType: null });
      await expect(service.resolveAccountTypeRequest('u1', true)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('suspend', () => {
    it('rejects an end date in the past', async () => {
      await expect(service.suspend('u1', new Date(Date.now() - 1), 'x')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('marks SUSPENDED and bumps tokenVersion to close every session', async () => {
      const until = new Date(Date.now() + 60_000);
      await service.suspend('u1', until, 'spam');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: {
          status: 'SUSPENDED',
          suspendedUntil: until,
          statusReason: 'spam',
          tokenVersion: { increment: 1 },
        },
      });
    });
  });

  it('setRole bumps tokenVersion', async () => {
    await service.setRole('u1', 'SUPPORT');
    expect(prisma.user.update.mock.calls[0][0].data).toEqual({
      role: 'SUPPORT',
      tokenVersion: { increment: 1 },
    });
  });

  it('countActiveAdmins ignores admins with a running suspension', async () => {
    prisma.user.findMany.mockResolvedValue([
      { status: 'ACTIVE', suspendedUntil: null },
      { status: 'SUSPENDED', suspendedUntil: new Date(Date.now() + 60_000) },
      { status: 'SUSPENDED', suspendedUntil: new Date(Date.now() - 60_000) },
    ]);
    await expect(service.countActiveAdmins()).resolves.toBe(2);
  });

  describe('grantVerification', () => {
    it('rejects an expiry in the past', async () => {
      await expect(
        service.grantVerification('u1', new Date(Date.now() - 1), 'admin'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('revokes the previous admin grant and creates a new one', async () => {
      const expiresAt = new Date(Date.now() + 86_400_000);
      await service.grantVerification('u1', expiresAt, 'admin');
      expect(prisma.verification.updateMany.mock.calls[0][0].where).toMatchObject({
        userId: 'u1',
        source: 'ADMIN_GRANT',
        revokedAt: null,
      });
      expect(prisma.verification.create.mock.calls[0][0].data).toMatchObject({
        userId: 'u1',
        source: 'ADMIN_GRANT',
        expiresAt,
        grantedById: 'admin',
      });
    });
  });

  it('touchLastSeen skips the write inside the 5-minute window', async () => {
    const now = new Date();
    await service.touchLastSeen({ id: 'u1', lastSeenAt: new Date(now.getTime() - 60_000) }, now);
    expect(prisma.user.update).not.toHaveBeenCalled();
    await service.touchLastSeen({ id: 'u1', lastSeenAt: new Date(now.getTime() - 600_000) }, now);
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
  });

  it('searchForAdmin matches cedula exactly and the rest case-insensitively', async () => {
    await service.searchForAdmin({ q: ' 1020 ' });
    const where = prisma.user.findMany.mock.calls[0][0].where;
    expect(where.AND[0].OR).toEqual([
      { name: { contains: '1020', mode: 'insensitive' } },
      { username: { contains: '1020', mode: 'insensitive' } },
      { email: { contains: '1020', mode: 'insensitive' } },
      { cedula: '1020' },
    ]);
  });
});
