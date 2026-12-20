import {
  applyDecorators, BadRequestException, CanActivate, ExecutionContext, ForbiddenException,
  Injectable, Logger, OnModuleInit, ServiceUnavailableException, SetMetadata, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { isAdminRoleIdentifier } from '../../common/utils/admin-override.util';
import { resolveScopedCompanyId } from '../../common/company-scope.util';

export type PartyType = 'CUSTOMER' | 'SUPPLIER';
export interface Party {
  companyId: string;
  id: string;
  type: PartyType;
  name: string;
  code: string;
}
export const PARTY_SESSION = 'party-session-only';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

// Never use a party login as an ERP identity or issue it an ERP JWT.
@Injectable()
export class PartyAccess implements OnModuleInit {
  private ready = false;
  constructor(private readonly db: DataSource) {}

  async onModuleInit() {
    try {
      await this.db.transaction(async manager => {
        await manager.query("SELECT pg_advisory_xact_lock(hashtext('pwi_party_portal_v1'))");
        await manager.query('CREATE SCHEMA IF NOT EXISTS pwi_portal');
        await manager.query('REVOKE ALL ON SCHEMA pwi_portal FROM PUBLIC');
        await manager.query(`CREATE TABLE IF NOT EXISTS pwi_portal.users (
          id uuid PRIMARY KEY, company_id uuid NOT NULL, role text NOT NULL,
          linked_customer_id uuid REFERENCES public.customers(id),
          linked_supplier_id uuid REFERENCES public.suppliers(id),
          email text UNIQUE NOT NULL, password_hash text NOT NULL, temporary_until timestamptz,
          session_hash text UNIQUE, session_until timestamptz,
          provisioned_by uuid NOT NULL, provisioned_at timestamptz NOT NULL DEFAULT now(),
          CHECK ((role='CUSTOMER_PORTAL' AND linked_customer_id IS NOT NULL AND linked_supplier_id IS NULL)
              OR (role='SUPPLIER_PORTAL' AND linked_supplier_id IS NOT NULL AND linked_customer_id IS NULL)),
          UNIQUE(company_id, linked_customer_id), UNIQUE(company_id, linked_supplier_id)
        )`);
        await manager.query('REVOKE ALL ON pwi_portal.users FROM PUBLIC');
      });
      this.ready = true;
    } catch {
      Logger.error('Portal access disabled. Check private schema permissions and party tables.', 'PartyAccess');
    }
  }

  private checkReady() {
    if (!this.ready) throw new ServiceUnavailableException('Party access is unavailable.');
  }

  async read<T>(work: (manager: EntityManager) => Promise<T>) {
    this.checkReady();
    const runner = this.db.createQueryRunner();
    await runner.connect();
    try {
      await runner.query('BEGIN READ ONLY, ISOLATION LEVEL REPEATABLE READ');
      const result = await work(runner.manager);
      await runner.query('COMMIT');
      return result;
    } catch (error) {
      await runner.query('ROLLBACK');
      throw error;
    } finally {
      await runner.release();
    }
  }

  private async profile(manager: EntityManager, companyId: string, type: PartyType, id: string): Promise<Party> {
    const source = type === 'CUSTOMER'
      ? 'SELECT name, customer_code AS code FROM public.customers p'
      : 'SELECT name, supplier_code AS code FROM public.suppliers p';
    const [row] = await manager.query(source + `
      WHERE p.company_id=$1 AND p.id=$2 AND p.is_active AND p.status='ACTIVE'
        AND (to_jsonb(p)->>'deleted_at') IS NULL`, [companyId, id]);
    if (!row?.code) throw new ForbiddenException('Party is unavailable.');
    return { companyId, type, id, code: row.code, name: row.name };
  }

  async provision(req: any, type: PartyType, id: string) {
    this.checkReady();
    const companyId = resolveScopedCompanyId(req);
    const admin = req.erpUser.id;
    const roles = await this.db.query(`SELECT r.name, r.role_code FROM public.user_roles ur
      JOIN public.roles r ON r.id=ur.role_id
      JOIN public.erp_users u ON u.id=ur.user_id AND u.auth_user_id=$2 AND u.is_active AND u.status='ACTIVE'
      WHERE ur.user_id=$1 AND ur.status='ACTIVE' AND ur.is_active AND r.status='ACTIVE' AND r.is_active`, [admin, req.user.id]);
    if (!roles.some((role: { name: string; role_code: string }) =>
      isAdminRoleIdentifier(role.name) || isAdminRoleIdentifier(role.role_code))) throw new ForbiddenException();
    const party = await this.profile(this.db.manager, companyId, type, id);
    const temporaryPassword = randomBytes(18).toString('base64url');
    const email = 'party-' + randomBytes(10).toString('hex') + '@portal.pwi.invalid';
    const column = type === 'CUSTOMER' ? 'linked_customer_id' : 'linked_supplier_id';
    const [user] = await this.db.query(`INSERT INTO pwi_portal.users
      (id, company_id, role, ${column}, email, password_hash, temporary_until, provisioned_by)
      VALUES ($1,$2,$3,$4,$5,$6,now()+interval '24 hours',$7)
      ON CONFLICT (company_id, ${column}) DO UPDATE SET
        password_hash=excluded.password_hash, temporary_until=excluded.temporary_until,
        session_hash=NULL, session_until=NULL, provisioned_at=now(), provisioned_by=excluded.provisioned_by
      RETURNING email`, [randomUUID(), companyId, type + '_PORTAL', id, email, await bcrypt.hash(temporaryPassword, 12), admin]);
    return { email: user.email, temporaryPassword, name: party.name, code: party.code };
  }

  async login(email: string, password: string, newPassword?: string) {
    this.checkReady();
    const [user] = await this.db.query(`SELECT id, company_id, linked_customer_id, linked_supplier_id,
      password_hash, temporary_until FROM pwi_portal.users
      WHERE email=$1 AND (temporary_until IS NULL OR temporary_until > now())`, [email.trim().toLowerCase()]);
    if (!user || Buffer.byteLength(password) > 72 || !await bcrypt.compare(password, user.password_hash)) {
      throw new UnauthorizedException();
    }
    await this.profile(this.db.manager, user.company_id, user.linked_customer_id ? 'CUSTOMER' : 'SUPPLIER',
      user.linked_customer_id || user.linked_supplier_id);
    if (user.temporary_until && !newPassword) return { changeRequired: true };
    if (newPassword && (!user.temporary_until || Buffer.byteLength(newPassword) > 72 ||
        newPassword.trim().length < 12 || newPassword === password)) {
      throw new BadRequestException('Choose a different password with at least 12 characters and at most 72 bytes.');
    }
    const session = 'pwi_party_' + randomBytes(32).toString('hex');
    // Compare-and-swap prevents a pending login from undoing an administrator reset.
    const [signed] = await this.db.query(`WITH signed AS (
      UPDATE pwi_portal.users SET session_hash=$1, session_until=now()+interval '30 minutes',
        password_hash=COALESCE($2,password_hash), temporary_until=NULL
      WHERE id=$3 AND password_hash=$4 AND (temporary_until IS NULL OR temporary_until>now()) RETURNING id
    ) SELECT id FROM signed`, [digest(session), newPassword ? await bcrypt.hash(newPassword, 12) : null, user.id, user.password_hash]);
    if (!signed) throw new UnauthorizedException();
    return { session };
  }

  async resolve(manager: EntityManager, hash: string) {
    const [user] = await manager.query(`SELECT company_id, linked_customer_id, linked_supplier_id
      FROM pwi_portal.users WHERE session_hash=$1 AND session_until>now() AND temporary_until IS NULL`, [hash]);
    if (!user) throw new UnauthorizedException();
    return this.profile(manager, user.company_id, user.linked_customer_id ? 'CUSTOMER' : 'SUPPLIER',
      user.linked_customer_id || user.linked_supplier_id);
  }

  async logout(hash: string) {
    await this.db.query('UPDATE pwi_portal.users SET session_hash=NULL, session_until=NULL WHERE session_hash=$1', [hash]);
    return { success: true };
  }
}

@Injectable()
export class PartyGuard implements CanActivate {
  constructor(private readonly access: PartyAccess) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const token = /^Bearer (pwi_party_[a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];
    if (!token) throw new UnauthorizedException();
    req.partyHash = digest(token);
    req.party = await this.access.read(manager => this.access.resolve(manager, req.partyHash));
    return true;
  }
}
export const PartySession = () => applyDecorators(SetMetadata(PARTY_SESSION, true), UseGuards(PartyGuard));
