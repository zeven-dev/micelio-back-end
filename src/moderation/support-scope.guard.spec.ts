import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role, SupportScope } from '@prisma/client';
import { SupportScopeGuard } from './support-scope.guard';

describe('SupportScopeGuard', () => {
  const ctx = (user: unknown) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => ({}),
      getClass: () => ({}),
    }) as unknown as ExecutionContext;

  const build = (scope: SupportScope | undefined, hasGrant: boolean) => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(scope),
    } as unknown as Reflector;
    const grants = { hasActiveGrant: jest.fn().mockResolvedValue(hasGrant) };
    return { guard: new SupportScopeGuard(reflector, grants as never), grants };
  };

  it('ADMIN pasa sin consultar grants', async () => {
    const { guard, grants } = build(SupportScope.REPORTS, false);
    await expect(guard.canActivate(ctx({ id: 'a', role: Role.ADMIN }))).resolves.toBe(true);
    expect(grants.hasActiveGrant).not.toHaveBeenCalled();
  });

  it('SUPPORT con grant vigente pasa; sin grant, 403', async () => {
    const ok = build(SupportScope.REPORTS, true);
    await expect(ok.guard.canActivate(ctx({ id: 's', role: Role.SUPPORT }))).resolves.toBe(true);
    const no = build(SupportScope.REPORTS, false);
    await expect(no.guard.canActivate(ctx({ id: 's', role: Role.SUPPORT }))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('es fail-closed: sin ámbito declarado, SUPPORT no pasa; USER nunca', async () => {
    const { guard } = build(undefined, true);
    await expect(guard.canActivate(ctx({ id: 's', role: Role.SUPPORT }))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(guard.canActivate(ctx({ id: 'u', role: Role.USER }))).resolves.toBe(false);
    await expect(guard.canActivate(ctx(undefined))).resolves.toBe(false);
  });
});
