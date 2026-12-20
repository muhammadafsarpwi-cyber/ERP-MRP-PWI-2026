import { Body, Controller, ForbiddenException, Get, Header, Post, Query, Req, UseGuards } from '@nestjs/common';
import { IsEmail, IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { Public } from '../auth/decorators/public.decorator';
import { AuthRateLimitGuard } from '../auth/guards/auth-rate-limit.guard';
import { OrgScopeGuard, ReadOnlyOrgScope, RequireOrgScope } from '../auth/guards/org-scope.guard';
import { PartyAccess, PartySession, PartyType } from '../auth/party-access';
import { statement } from './party-ledger';

class Provision {
  @IsIn(['CUSTOMER', 'SUPPLIER']) type: PartyType;
  @IsUUID() id: string;
}

class Credentials {
  @IsEmail() @Length(1, 128) email: string;
  @IsString() @Length(1, 72) password: string;
  @IsOptional() @IsString() @Length(12, 72) newPassword?: string;
}

@Controller('portal')
export class PortalController {
  constructor(private readonly access: PartyAccess) {}

  @Post('provision-party-user')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(OrgScopeGuard)
  @RequireOrgScope()
  @ReadOnlyOrgScope()
  provision(@Req() req: any, @Body() body: Provision) {
    return this.access.provision(req, body.type, body.id);
  }

  @Post('login')
  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Header('Cache-Control', 'private, no-store')
  login(@Body() body: Credentials) {
    return this.access.login(body.email, body.password, body.newPassword);
  }

  @Post('logout')
  @PartySession()
  logout(@Req() req: any) {
    return this.access.logout(req.partyHash);
  }

  @Get('my-ledger')
  @PartySession()
  @Header('Cache-Control', 'private, no-store')
  ledger(@Req() req: any, @Query() query: Record<string, unknown>) {
    if (Object.keys(query).some(key => key !== 'type' && key !== 'code') ||
        (Object.keys(query).length && (typeof query.type !== 'string' || typeof query.code !== 'string' ||
          !query.type || !query.code || query.code.length > 255))) throw new ForbiddenException();
    return this.access.read(manager => statement(manager, req.party, {
      type: query.type as string, code: query.code as string,
    }));
  }
}
