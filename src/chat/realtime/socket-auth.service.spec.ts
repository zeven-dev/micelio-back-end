import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AccountStatus } from '@prisma/client';
import { UserAccountsService } from '../../users/user-accounts.service';
import { SocketAuthService } from './socket-auth.service';

const SECRET = 'access-secret';

describe('SocketAuthService', () => {
  let jwt: JwtService;
  let accounts: { getAuthState: jest.Mock; touchLastSeen: jest.Mock };
  let service: SocketAuthService;

  const state = (over: Record<string, unknown> = {}) => ({
    id: 'u1',
    email: 'u1@x.co',
    role: 'USER',
    tokenVersion: 0,
    status: AccountStatus.ACTIVE,
    suspendedUntil: null,
    statusReason: null,
    deletionScheduledAt: null,
    ...over,
  });
  const sign = (payload: object, options: object = {}) =>
    jwt.signAsync(
      { sub: 'u1', email: 'u1@x.co', role: 'USER', tv: 0, ...payload },
      {
        secret: SECRET,
        expiresIn: '15m',
        ...options,
      },
    );

  beforeEach(() => {
    jwt = new JwtService({});
    accounts = {
      getAuthState: jest.fn().mockResolvedValue(state()),
      touchLastSeen: jest.fn().mockResolvedValue(undefined),
    };
    service = new SocketAuthService(
      jwt,
      { get: () => SECRET } as unknown as ConfigService,
      accounts as unknown as UserAccountsService,
    );
  });

  it('acepta un access token válido', async () => {
    const user = await service.authenticate(await sign({}));
    expect(user).toMatchObject({ id: 'u1', role: 'USER', tv: 0 });
  });

  it('rechaza token ausente, mal firmado, de otro secreto o vencido', async () => {
    await expect(service.authenticate(undefined)).rejects.toThrow();
    await expect(service.authenticate('x.y.z')).rejects.toThrow();
    await expect(service.authenticate(await sign({}, { secret: 'otro' }))).rejects.toThrow();
    await expect(service.authenticate(await sign({}, { expiresIn: -10 }))).rejects.toThrow();
  });

  it('rechaza un tokenVersion viejo (sesión cerrada por cambio de contraseña/suspensión)', async () => {
    accounts.getAuthState.mockResolvedValue(state({ tokenVersion: 3 }));
    await expect(service.authenticate(await sign({ tv: 0 }))).rejects.toThrow();
  });

  it('rechaza cuentas suspendidas o baneadas', async () => {
    const future = new Date(Date.now() + 86_400_000);
    accounts.getAuthState.mockResolvedValue(
      state({ status: AccountStatus.SUSPENDED, suspendedUntil: future }),
    );
    await expect(service.authenticate(await sign({}))).rejects.toThrow();
    accounts.getAuthState.mockResolvedValue(state({ status: AccountStatus.BANNED }));
    await expect(service.authenticate(await sign({}))).rejects.toThrow();
  });

  it('revalidate: false si venció el token, cambió tokenVersion o se suspendió', async () => {
    const user = {
      id: 'u1',
      role: 'USER' as const,
      tv: 0,
      exp: Math.floor(Date.now() / 1000) + 600,
    };
    expect(await service.revalidate(user)).toBe(true);
    expect(await service.revalidate(user, Date.now() + 700_000)).toBe(false);
    accounts.getAuthState.mockResolvedValue(state({ tokenVersion: 1 }));
    expect(await service.revalidate(user)).toBe(false);
    accounts.getAuthState.mockResolvedValue(state({ status: AccountStatus.BANNED }));
    expect(await service.revalidate(user)).toBe(false);
    accounts.getAuthState.mockResolvedValue(null);
    expect(await service.revalidate(user)).toBe(false);
  });
});
