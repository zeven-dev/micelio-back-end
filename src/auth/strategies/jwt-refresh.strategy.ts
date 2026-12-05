import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthenticatedUser } from '../interfaces/authenticated-user.interface';
import { UserAccountsService } from '../../users/user-accounts.service';
import { JwtPayload } from '../interfaces/jwt-payload.interface';
import { validateSession } from './validate-session';

function extractFromCookie(req: Request): string | null {
  return req?.cookies?.refresh_token ?? null;
}

@Injectable()
export class JwtRefreshStrategy extends PassportStrategy(Strategy, 'jwt-refresh') {
  constructor(
    configService: ConfigService,
    private readonly accounts: UserAccountsService,
  ) {
    super({
      // Browsers send the refresh token via the httpOnly cookie; native clients
      // (no persistent cookie jar) send it explicitly as a Bearer token instead.
      jwtFromRequest: ExtractJwt.fromExtractors([
        extractFromCookie,
        ExtractJwt.fromAuthHeaderAsBearerToken(),
      ]),
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('jwt.refreshSecret')!,
      passReqToCallback: false,
    });
  }

  validate(payload: JwtPayload): Promise<AuthenticatedUser> {
    return validateSession(payload, this.accounts);
  }
}
