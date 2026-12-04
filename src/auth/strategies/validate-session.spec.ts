import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { UserAccountsService } from '../../users/user-accounts.service';
import { validateSession } from './validate-session';

describe('validateSession', () => {
  const state = {
    id: 'u1',
    email: 'u1@example.com',
    role: 'ADMIN',
    status: 'ACTIVE',
    suspendedUntil: null,
    statusReason: null,
    tokenVersion: 2,
    lastSeenAt: null,
  };
  let accounts: { getAuthState: jest.Mock; touchLastSeen: jest.Mock };

  beforeEach(() => {
    accounts = {
      getAuthState: jest.fn().mockResolvedValue(state),
      touchLastSeen: jest.fn().mockResolvedValue(undefined),
    };
  });

  const run = (payload: object) =>
    validateSession(payload as never, accounts as unknown as UserAccountsService);

  it('returns the user with the role read from the database, not the token', async () => {
    await expect(run({ sub: 'u1', email: 'x', role: 'USER', tv: 2 })).resolves.toEqual({
      id: 'u1',
      email: 'u1@example.com',
      role: 'ADMIN',
    });
    expect(accounts.touchLastSeen).toHaveBeenCalled();
  });

  it('rejects a token whose tokenVersion is stale (401)', async () => {
    await expect(run({ sub: 'u1', tv: 1 })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('reads a missing `tv` as 0 so tokens issued before this change keep working', async () => {
    accounts.getAuthState.mockResolvedValue({ ...state, tokenVersion: 0 });
    await expect(run({ sub: 'u1' })).resolves.toMatchObject({ id: 'u1' });
  });

  it('rejects a deleted user (401)', async () => {
    accounts.getAuthState.mockResolvedValue(null);
    await expect(run({ sub: 'u1', tv: 2 })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a currently suspended account (403)', async () => {
    accounts.getAuthState.mockResolvedValue({
      ...state,
      status: 'SUSPENDED',
      suspendedUntil: new Date(Date.now() + 60_000),
    });
    await expect(run({ sub: 'u1', tv: 2 })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects a payload without subject (401)', async () => {
    await expect(run({})).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
