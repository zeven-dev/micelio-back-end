import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { UsersService } from '../users/users.service';
import { AuthService } from './auth.service';
import { UserAccountsService } from '../users/user-accounts.service';
import { EmailCodesService } from './email-codes.service';
import { AccountClosureService } from '../users/account-closure.service';

describe('AuthService', () => {
  let authService: AuthService;
  let usersService: jest.Mocked<UsersService>;
  let jwtService: jest.Mocked<JwtService>;
  let emailCodes: jest.Mocked<EmailCodesService>;
  let accounts: jest.Mocked<UserAccountsService>;
  let closure: jest.Mocked<AccountClosureService>;

  const configValues: Record<string, unknown> = {
    'jwt.accessSecret': 'access-secret',
    'jwt.accessExpiresIn': '15m',
    'jwt.refreshSecret': 'refresh-secret',
    'jwt.refreshExpiresIn': '7d',
    nodeEnv: 'test',
  };

  beforeEach(() => {
    usersService = {
      findByEmail: jest.fn(),
      findByUsername: jest.fn(),
      findByCedula: jest.fn(),
      findById: jest.fn(),
      create: jest.fn(),
      markEmailVerified: jest.fn(),
      updatePasswordHash: jest.fn(),
    } as unknown as jest.Mocked<UsersService>;

    accounts = {
      bumpTokenVersion: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<UserAccountsService>;

    emailCodes = {
      issue: jest.fn().mockResolvedValue(true),
      consume: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<EmailCodesService>;

    jwtService = {
      signAsync: jest.fn().mockResolvedValue('signed-token'),
    } as unknown as jest.Mocked<JwtService>;

    const configService = {
      get: jest.fn((key: string) => configValues[key]),
    } as unknown as ConfigService;

    closure = {
      close: jest.fn().mockResolvedValue(new Date('2027-01-11T00:00:00.000Z')),
      reactivate: jest.fn().mockResolvedValue(undefined),
      isWithinGrace: jest.fn(
        (u: { deletionScheduledAt: Date | null }) =>
          u.deletionScheduledAt !== null && u.deletionScheduledAt.getTime() > Date.now(),
      ),
    } as unknown as jest.Mocked<AccountClosureService>;

    authService = new AuthService(
      usersService,
      jwtService,
      configService,
      emailCodes,
      accounts,
      closure,
    );
  });

  const validRegisterDto = {
    email: 'new@example.com',
    password: 'password123',
    name: 'Ada Lovelace',
    username: 'ada.lovelace',
    cedula: '1020304050',
  };

  describe('register', () => {
    it('throws ConflictException when the email is already taken', async () => {
      usersService.findByEmail.mockResolvedValue({
        id: '1',
        email: 'taken@example.com',
        passwordHash: 'hash',
        name: null,
        role: 'USER',
      } as any);

      await expect(
        authService.register({ ...validRegisterDto, email: 'taken@example.com' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('throws ConflictException when the username is already taken', async () => {
      usersService.findByEmail.mockResolvedValue(null);
      usersService.findByUsername.mockResolvedValue({ id: '1' } as any);

      await expect(authService.register(validRegisterDto)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('throws ConflictException when the cedula is already taken', async () => {
      usersService.findByEmail.mockResolvedValue(null);
      usersService.findByUsername.mockResolvedValue(null);
      usersService.findByCedula.mockResolvedValue({ id: '1' } as any);

      await expect(authService.register(validRegisterDto)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('creates the user, sends a verification code and does not log in', async () => {
      usersService.findByEmail.mockResolvedValue(null);
      usersService.findByUsername.mockResolvedValue(null);
      usersService.findByCedula.mockResolvedValue(null);
      usersService.create.mockResolvedValue({
        id: '1',
        email: 'new@example.com',
        passwordHash: 'hashed',
        name: 'Ada Lovelace',
        role: 'USER',
      } as any);

      const result = await authService.register(validRegisterDto);

      expect(usersService.create).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'new@example.com', username: 'ada.lovelace' }),
      );
      expect(emailCodes.issue).toHaveBeenCalledWith(
        expect.objectContaining({ id: '1' }),
        'EMAIL_VERIFICATION',
      );
      expect(result).toEqual({ email: 'new@example.com', verificationRequired: true });
      expect(jwtService.signAsync).not.toHaveBeenCalled();
    });

    // Carrera real: las pre-consultas pasan y otro registro se cuela antes del insert,
    // así que el índice único de la base es quien rechaza. Debe seguir siendo un 409.
    describe('when the unique index rejects the insert (concurrent register)', () => {
      function duplicateKeyError(indexName: string) {
        return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test',
          meta: { target: [indexName] },
        });
      }

      beforeEach(() => {
        usersService.findByEmail.mockResolvedValue(null);
        usersService.findByUsername.mockResolvedValue(null);
        usersService.findByCedula.mockResolvedValue(null);
      });

      it.each([
        ['users_email_key', 'Ya existe una cuenta con ese correo electrónico'],
        ['users_username_key', 'Ese username ya está en uso'],
        ['users_cedula_key', 'Ya existe una cuenta con esa cédula'],
      ])('maps %s to a 409 naming the field', async (indexName, message) => {
        usersService.create.mockRejectedValue(duplicateKeyError(indexName));

        await expect(authService.register(validRegisterDto)).rejects.toMatchObject({
          status: 409,
          message,
        });
      });

      it('rethrows errors that are not unique-constraint violations', async () => {
        usersService.create.mockRejectedValue(new Error('la base se cayó'));

        await expect(authService.register(validRegisterDto)).rejects.toThrow('la base se cayó');
      });
    });
  });

  describe('login', () => {
    it('throws UnauthorizedException when the user does not exist', async () => {
      usersService.findByEmail.mockResolvedValue(null);

      await expect(
        authService.login({ email: 'missing@example.com', password: 'password123' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('throws UnauthorizedException when the password does not match', async () => {
      const passwordHash = await bcrypt.hash('correct-password', 4);
      usersService.findByEmail.mockResolvedValue({
        id: '1',
        email: 'user@example.com',
        passwordHash,
        name: null,
        role: 'USER',
      } as any);

      await expect(
        authService.login({ email: 'user@example.com', password: 'wrong-password' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects an unconfirmed email with EMAIL_NOT_VERIFIED and sends a code', async () => {
      const passwordHash = await bcrypt.hash('correct-password', 4);
      usersService.findByEmail.mockResolvedValue({
        id: '1',
        email: 'user@example.com',
        passwordHash,
        name: null,
        role: 'USER',
        emailVerifiedAt: null,
      } as any);

      const attempt = authService.login({
        email: 'user@example.com',
        password: 'correct-password',
      });

      await expect(attempt).rejects.toBeInstanceOf(ForbiddenException);
      await expect(attempt).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'EMAIL_NOT_VERIFIED' }),
      });
      expect(emailCodes.issue).toHaveBeenCalledWith(
        expect.objectContaining({ id: '1' }),
        'EMAIL_VERIFICATION',
      );
      expect(jwtService.signAsync).not.toHaveBeenCalled();
    });

    it('does not send a code when the password is wrong', async () => {
      const passwordHash = await bcrypt.hash('correct-password', 4);
      usersService.findByEmail.mockResolvedValue({
        id: '1',
        passwordHash,
        emailVerifiedAt: null,
      } as any);

      await expect(
        authService.login({ email: 'user@example.com', password: 'wrong-password' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(emailCodes.issue).not.toHaveBeenCalled();
    });

    it('returns tokens when the credentials are valid', async () => {
      const passwordHash = await bcrypt.hash('correct-password', 4);
      usersService.findByEmail.mockResolvedValue({
        id: '1',
        email: 'user@example.com',
        passwordHash,
        name: null,
        role: 'USER',
        emailVerifiedAt: new Date(),
      } as any);

      const result = await authService.login({
        email: 'user@example.com',
        password: 'correct-password',
      });

      expect(result.accessToken).toBe('signed-token');
    });

    describe('account status (etapa 1 del admin)', () => {
      const activeUser = async (overrides: Record<string, unknown> = {}) => ({
        id: '1',
        email: 'user@example.com',
        passwordHash: await bcrypt.hash('correct-password', 4),
        name: null,
        role: 'USER',
        status: 'ACTIVE',
        suspendedUntil: null,
        statusReason: null,
        tokenVersion: 3,
        emailVerifiedAt: new Date(),
        ...overrides,
      });

      it('rejects a suspended account with 403 ACCOUNT_SUSPENDED, reason and date', async () => {
        const until = new Date(Date.now() + 86_400_000);
        usersService.findByEmail.mockResolvedValue(
          (await activeUser({
            status: 'SUSPENDED',
            suspendedUntil: until,
            statusReason: 'spam',
          })) as any,
        );

        await expect(
          authService.login({ email: 'user@example.com', password: 'correct-password' }),
        ).rejects.toMatchObject({
          status: 403,
          response: {
            code: 'ACCOUNT_SUSPENDED',
            details: { until: until.toISOString(), reason: 'spam' },
          },
        });
      });

      it('does not reveal the status when the password is wrong', async () => {
        usersService.findByEmail.mockResolvedValue(
          (await activeUser({
            status: 'SUSPENDED',
            suspendedUntil: new Date(Date.now() + 86_400_000),
          })) as any,
        );

        await expect(
          authService.login({ email: 'user@example.com', password: 'wrong-password' }),
        ).rejects.toBeInstanceOf(UnauthorizedException);
      });

      it('lets in an account whose suspension already ended', async () => {
        usersService.findByEmail.mockResolvedValue(
          (await activeUser({
            status: 'SUSPENDED',
            suspendedUntil: new Date(Date.now() - 1000),
          })) as any,
        );

        const result = await authService.login({
          email: 'user@example.com',
          password: 'correct-password',
        });
        expect(result.accessToken).toBe('signed-token');
      });

      it('rejects a banned account with 403 ACCOUNT_BANNED', async () => {
        usersService.findByEmail.mockResolvedValue((await activeUser({ status: 'BANNED' })) as any);

        await expect(
          authService.login({ email: 'user@example.com', password: 'correct-password' }),
        ).rejects.toMatchObject({ status: 403, response: { code: 'ACCOUNT_BANNED' } });
      });

      it('signs the current tokenVersion into both tokens as `tv`', async () => {
        usersService.findByEmail.mockResolvedValue((await activeUser()) as any);

        await authService.login({ email: 'user@example.com', password: 'correct-password' });

        expect(jwtService.signAsync).toHaveBeenCalledTimes(2);
        for (const [payload] of jwtService.signAsync.mock.calls) {
          expect(payload).toMatchObject({ sub: '1', tv: 3 });
        }
      });
    });
  });

  describe('verifyEmail', () => {
    const unverified = {
      id: '1',
      email: 'user@example.com',
      name: null,
      role: 'USER',
      emailVerifiedAt: null,
    };

    it('consumes the code, marks the email verified and returns tokens', async () => {
      usersService.findByEmail.mockResolvedValue(unverified as any);

      const result = await authService.verifyEmail({ email: 'user@example.com', code: '123456' });

      expect(emailCodes.consume).toHaveBeenCalledWith('1', 'EMAIL_VERIFICATION', '123456');
      expect(usersService.markEmailVerified).toHaveBeenCalledWith('1');
      expect(result.accessToken).toBe('signed-token');
    });

    it('does not mark the email when the code is rejected', async () => {
      usersService.findByEmail.mockResolvedValue(unverified as any);
      emailCodes.consume.mockRejectedValue(new BadRequestException());

      await expect(
        authService.verifyEmail({ email: 'user@example.com', code: '000000' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(usersService.markEmailVerified).not.toHaveBeenCalled();
    });

    it('refuses to hand out a session for an already confirmed email', async () => {
      usersService.findByEmail.mockResolvedValue({
        ...unverified,
        emailVerifiedAt: new Date(),
      } as any);

      await expect(
        authService.verifyEmail({ email: 'user@example.com', code: '123456' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(jwtService.signAsync).not.toHaveBeenCalled();
    });

    it('gives the same 400 for an unknown email', async () => {
      usersService.findByEmail.mockResolvedValue(null);

      await expect(
        authService.verifyEmail({ email: 'nobody@example.com', code: '123456' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('resendVerification and forgotPassword', () => {
    it('stay silent for unknown emails', async () => {
      usersService.findByEmail.mockResolvedValue(null);

      await authService.resendVerification('nobody@example.com');
      await authService.forgotPassword('nobody@example.com');

      expect(emailCodes.issue).not.toHaveBeenCalled();
    });

    it('does not resend a verification code to a confirmed email', async () => {
      usersService.findByEmail.mockResolvedValue({ id: '1', emailVerifiedAt: new Date() } as any);

      await authService.resendVerification('user@example.com');

      expect(emailCodes.issue).not.toHaveBeenCalled();
    });

    it('sends a reset code to an existing account', async () => {
      usersService.findByEmail.mockResolvedValue({ id: '1', email: 'user@example.com' } as any);

      await authService.forgotPassword('user@example.com');

      expect(emailCodes.issue).toHaveBeenCalledWith(
        expect.objectContaining({ id: '1' }),
        'PASSWORD_RESET',
      );
    });
  });

  describe('resetPassword', () => {
    it('stores the new hash and confirms the email', async () => {
      usersService.findByEmail.mockResolvedValue({ id: '1', emailVerifiedAt: null } as any);

      await authService.resetPassword({
        email: 'user@example.com',
        code: '123456',
        newPassword: 'new-password-1',
      });

      expect(emailCodes.consume).toHaveBeenCalledWith('1', 'PASSWORD_RESET', '123456');
      const [, hash] = usersService.updatePasswordHash.mock.calls[0];
      await expect(bcrypt.compare('new-password-1', hash)).resolves.toBe(true);
      expect(usersService.markEmailVerified).toHaveBeenCalledWith('1');
      expect(accounts.bumpTokenVersion).toHaveBeenCalledWith('1');
    });

    it('does not touch the password when the code is rejected', async () => {
      usersService.findByEmail.mockResolvedValue({ id: '1' } as any);
      emailCodes.consume.mockRejectedValue(new BadRequestException());

      await expect(
        authService.resetPassword({
          email: 'user@example.com',
          code: '000000',
          newPassword: 'x'.repeat(8),
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(usersService.updatePasswordHash).not.toHaveBeenCalled();
    });
  });

  describe('changePassword', () => {
    it('requires the current password', async () => {
      usersService.findById.mockResolvedValue({
        id: '1',
        passwordHash: await bcrypt.hash('current-pass', 4),
      } as any);

      await expect(
        authService.changePassword('1', {
          currentPassword: 'wrong',
          newPassword: 'new-password-1',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(usersService.updatePasswordHash).not.toHaveBeenCalled();
    });

    it('stores the new hash and returns fresh tokens', async () => {
      usersService.findById.mockResolvedValue({
        id: '1',
        email: 'user@example.com',
        name: null,
        role: 'USER',
        tokenVersion: 3,
        passwordHash: await bcrypt.hash('current-pass', 4),
      } as any);

      const result = await authService.changePassword('1', {
        currentPassword: 'current-pass',
        newPassword: 'new-password-1',
      });

      expect(usersService.updatePasswordHash).toHaveBeenCalledWith('1', expect.any(String));
      expect(accounts.bumpTokenVersion).toHaveBeenCalledWith('1');
      expect(jwtService.signAsync).toHaveBeenCalledWith(
        expect.objectContaining({ tv: 4 }),
        expect.anything(),
      );
      expect(result.accessToken).toBe('signed-token');
    });
  });

  describe('cierre de cuenta', () => {
    const base = {
      id: '1',
      email: 'user@example.com',
      name: null,
      role: 'USER',
      tokenVersion: 0,
      emailVerifiedAt: new Date(),
      suspendedUntil: null,
      statusReason: null,
    };

    it('closeAccount exige la contraseña correcta y programa el borrado', async () => {
      const passwordHash = await bcrypt.hash('correct-password', 4);
      usersService.findById.mockResolvedValue({ ...base, passwordHash } as any);

      await expect(
        authService.closeAccount('1', { password: 'mala-contraseña' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(closure.close).not.toHaveBeenCalled();

      await expect(
        authService.closeAccount('1', { password: 'correct-password' }),
      ).resolves.toEqual({ scheduledDeletionAt: '2027-01-11T00:00:00.000Z' });
      expect(closure.close).toHaveBeenCalledWith('1');
    });

    it('login dentro de la gracia reactiva la cuenta y lo avisa', async () => {
      const passwordHash = await bcrypt.hash('correct-password', 4);
      usersService.findByEmail.mockResolvedValue({
        ...base,
        passwordHash,
        status: 'CLOSED',
        deletionScheduledAt: new Date(Date.now() + 86_400_000),
      } as any);
      jwtService.signAsync.mockResolvedValue('token');

      const result = await authService.login({
        email: 'user@example.com',
        password: 'correct-password',
      });

      expect(closure.reactivate).toHaveBeenCalledWith('1');
      expect(result.reactivated).toBe(true);
    });

    it('login con la gracia vencida es como si la cuenta no existiera', async () => {
      const passwordHash = await bcrypt.hash('correct-password', 4);
      usersService.findByEmail.mockResolvedValue({
        ...base,
        passwordHash,
        status: 'CLOSED',
        deletionScheduledAt: new Date(Date.now() - 1000),
      } as any);

      await expect(
        authService.login({ email: 'user@example.com', password: 'correct-password' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(closure.reactivate).not.toHaveBeenCalled();
    });

    it('login con contraseña mala no reactiva ni revela el estado', async () => {
      const passwordHash = await bcrypt.hash('correct-password', 4);
      usersService.findByEmail.mockResolvedValue({
        ...base,
        passwordHash,
        status: 'CLOSED',
        deletionScheduledAt: new Date(Date.now() + 86_400_000),
      } as any);

      await expect(
        authService.login({ email: 'user@example.com', password: 'otra' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(closure.reactivate).not.toHaveBeenCalled();
    });
  });
});
