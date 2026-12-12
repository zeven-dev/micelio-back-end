import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role, SupportScope } from '@prisma/client';
import { SupportGrantsService } from './support-grants.service';

export const SUPPORT_SCOPE_KEY = 'supportScope';

/** Exige, a un SUPPORT, un grant vigente de este ámbito. ADMIN pasa siempre. */
export const RequireSupportScope = (scope: SupportScope) => SetMetadata(SUPPORT_SCOPE_KEY, scope);

/**
 * Se usa con `@UseGuards(SupportScopeGuard)` además de `@Roles(ADMIN, SUPPORT)`: `RolesGuard`
 * decide el rol y este guard decide si el SUPPORT tiene la delegación. Fail-closed: sin
 * `@RequireSupportScope` el SUPPORT no pasa.
 */
@Injectable()
export class SupportScopeGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly grants: SupportGrantsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { user } = context.switchToHttp().getRequest();
    if (!user) return false;
    if (user.role === Role.ADMIN) return true;
    if (user.role !== Role.SUPPORT) return false;
    const scope = this.reflector.getAllAndOverride<SupportScope | undefined>(SUPPORT_SCOPE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!scope || !(await this.grants.hasActiveGrant(user.id, scope))) {
      throw new ForbiddenException('No tienes habilitado este ámbito; pídelo a un administrador');
    }
    return true;
  }
}
