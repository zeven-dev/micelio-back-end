import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { EMAIL_CODE_MAX_ATTEMPTS, EmailCodesService } from './email-codes.service';

describe('EmailCodesService', () => {
  const now = new Date('2026-12-04T12:00:00Z');
  const user = { id: 'u1', email: 'user@example.com', name: 'Ada' };

  let prisma: {
    emailCode: Record<'findFirst' | 'updateMany' | 'create' | 'update', jest.Mock>;
    $transaction: jest.Mock;
  };
  let mail: jest.Mocked<MailService>;
  let service: EmailCodesService;

  beforeEach(() => {
    prisma = {
      emailCode: {
        findFirst: jest.fn(),
        updateMany: jest.fn().mockReturnValue('updateMany'),
        create: jest.fn().mockReturnValue('create'),
        update: jest.fn(),
      },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    mail = { send: jest.fn().mockResolvedValue(undefined) };
    const config = {
      get: jest.fn().mockReturnValue('refresh-secret-for-tests'),
    } as unknown as ConfigService;
    service = new EmailCodesService(prisma as unknown as PrismaService, config, mail);
  });

  /** Emite un código y devuelve el que salió en el correo junto al hash guardado. */
  async function issueAndCapture() {
    prisma.emailCode.findFirst.mockResolvedValueOnce(null);
    await service.issue(user, 'EMAIL_VERIFICATION', now);
    const code = /\b(\d{6})\b/.exec(mail.send.mock.calls[0][0].text)![1];
    const { codeHash } = prisma.emailCode.create.mock.calls[0][0].data;
    return { code, codeHash };
  }

  describe('issue', () => {
    it('stores only a hash, invalidates older codes and mails a 6-digit code', async () => {
      const { code, codeHash } = await issueAndCapture();

      expect(code).toMatch(/^\d{6}$/);
      expect(codeHash).not.toContain(code);
      expect(prisma.emailCode.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', purpose: 'EMAIL_VERIFICATION', consumedAt: null },
        data: { consumedAt: now },
      });
      expect(prisma.emailCode.create.mock.calls[0][0].data.expiresAt).toEqual(
        new Date('2026-12-04T12:15:00Z'),
      );
      expect(mail.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'user@example.com' }));
    });

    it('does not send another code within the 60 s cooldown', async () => {
      prisma.emailCode.findFirst.mockResolvedValue({ createdAt: new Date('2026-12-04T11:59:30Z') });

      await expect(service.issue(user, 'EMAIL_VERIFICATION', now)).resolves.toBe(false);
      expect(mail.send).not.toHaveBeenCalled();
    });

    it('sends again once the cooldown has passed', async () => {
      prisma.emailCode.findFirst.mockResolvedValue({ createdAt: new Date('2026-12-04T11:58:59Z') });

      await expect(service.issue(user, 'EMAIL_VERIFICATION', now)).resolves.toBe(true);
    });
  });

  describe('consume', () => {
    function activeCode(codeHash: string, overrides: object = {}) {
      return {
        id: 'c1',
        codeHash,
        attempts: 0,
        expiresAt: new Date('2026-12-04T12:10:00Z'),
        ...overrides,
      };
    }

    it('marks the matching code as consumed', async () => {
      const { code, codeHash } = await issueAndCapture();
      prisma.emailCode.findFirst.mockResolvedValue(activeCode(codeHash));

      await service.consume('u1', 'EMAIL_VERIFICATION', code, now);

      expect(prisma.emailCode.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { consumedAt: now },
      });
    });

    it('counts a wrong attempt and rejects', async () => {
      const { code, codeHash } = await issueAndCapture();
      const wrong = code === '000000' ? '111111' : '000000';
      prisma.emailCode.findFirst.mockResolvedValue(activeCode(codeHash));

      await expect(service.consume('u1', 'EMAIL_VERIFICATION', wrong, now)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.emailCode.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { attempts: { increment: 1 } },
      });
    });

    it.each([
      ['expired', { expiresAt: new Date('2026-12-04T11:59:59Z') }],
      ['out of attempts', { attempts: EMAIL_CODE_MAX_ATTEMPTS }],
    ])('rejects even the right code when %s', async (_label, overrides) => {
      const { code, codeHash } = await issueAndCapture();
      prisma.emailCode.findFirst.mockResolvedValue(activeCode(codeHash, overrides));

      await expect(service.consume('u1', 'EMAIL_VERIFICATION', code, now)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.emailCode.update).not.toHaveBeenCalled();
    });

    it('rejects when there is no active code', async () => {
      prisma.emailCode.findFirst.mockResolvedValue(null);

      await expect(
        service.consume('u1', 'EMAIL_VERIFICATION', '123456', now),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
