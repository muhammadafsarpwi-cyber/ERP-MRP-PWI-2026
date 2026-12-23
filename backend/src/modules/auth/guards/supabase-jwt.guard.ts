import { PARTY_SESSION } from '../party-access';
import { Injectable, CanActivate, ExecutionContext, UnauthorizedException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SupabaseJwtPayload } from '../interfaces/supabase-user.interface';
import { SupabaseAuthService } from '../services/supabase-auth.service';
import { AuthSessionService } from '../services/auth-session.service';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { sessionIdentityOf } from '../session-identity';

@Injectable()
export class SupabaseJwtGuard implements CanActivate {
  private readonly logger = new Logger(SupabaseJwtGuard.name);

  constructor(
    private readonly supabaseAuthService: SupabaseAuthService,
    private readonly reflector: Reflector,
    private readonly sessions: AuthSessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Only the two explicitly guarded portal handlers accept opaque party sessions.
    if (this.reflector.get<boolean>(PARTY_SESSION, context.getHandler())) return true;
    if (context.getType() === 'http' && /^Bearer\s+pwi_party_/i.test(
      context.switchToHttp().getRequest().headers?.authorization || '',
    )) throw new UnauthorizedException('Portal session cannot access this resource.');
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    // The guard is global and is also applied explicitly on existing routes.
    // Reuse the identity established by the global invocation.
    if (request.user) {
      return true;
    }
    const token = this.extractTokenFromHeader(request);

    if (!token) {
      throw new UnauthorizedException('No authentication token provided');
    }

    let payload: SupabaseJwtPayload;
    try {
      payload = await this.supabaseAuthService.verifyToken(token);
    } catch (error) {
      throw new UnauthorizedException('Invalid authentication token');
    }
    // A signed-out session is refused here, and "last seen" is kept up to date.
    await this.sessions.assertActive(request, token);
    request.user = {
      id: payload.sub,
      email: payload.email,
      role: payload.role,
    };
    request.authSessionId = sessionIdentityOf(token)?.sessionId ?? null;
    return true;
  }

  private extractTokenFromHeader(request: any): string | undefined {
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    return type === 'Bearer' ? token : undefined;
  }
}
