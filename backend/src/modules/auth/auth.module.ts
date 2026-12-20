import { PartyAccess, PartyGuard } from './party-access';
import { Module, forwardRef } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SupabaseAuthService } from './services/supabase-auth.service';
import { AuthService } from './services/auth.service';
import { WebAuthnService } from './services/webauthn.service';
import { LoginAttemptService } from './services/login-attempt.service';
import { UserPasskey } from './entities/user-passkey.entity';
import { AuthController } from './controllers/auth.controller';
import { SupabaseJwtGuard } from './guards/supabase-jwt.guard';
import { PermissionGuard } from './guards/permission.guard';
import { OrgScopeGuard } from './guards/org-scope.guard';
import { DivisionScopeGuard } from './guards/division-scope.guard';
import { AuthRateLimitGuard } from './guards/auth-rate-limit.guard';
import { CompanyScopeGuard } from './guards/company-scope.guard';
import { UserModule } from '../user/user.module';
import { PermissionModule } from '../permission/permission.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([UserPasskey]),
    forwardRef(() => UserModule),
    forwardRef(() => PermissionModule),
  ],
  controllers: [AuthController],
  providers: [
    PartyAccess, PartyGuard,
    SupabaseAuthService,
    AuthService,
    WebAuthnService,
    LoginAttemptService,
    {
      provide: APP_GUARD,
      useClass: SupabaseJwtGuard,
    },
    // H4: must stay AFTER SupabaseJwtGuard (global guards run in this order).
    {
      provide: APP_GUARD,
      useClass: CompanyScopeGuard,
    },
    SupabaseJwtGuard,
    PermissionGuard,
    OrgScopeGuard,
    DivisionScopeGuard,
    AuthRateLimitGuard,
  ],
  exports: [
    PartyAccess, PartyGuard,
    SupabaseAuthService,
    AuthService,
    SupabaseJwtGuard,
    PermissionGuard,
    OrgScopeGuard,
    DivisionScopeGuard,
    AuthRateLimitGuard,
  ],
})
export class AuthModule {}
