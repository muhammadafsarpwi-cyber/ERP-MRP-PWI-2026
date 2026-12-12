import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransportFuture,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/server';
import { isIP } from 'net';
import { auditActorFromRequest, recordActivityLog } from '../../../common/utils/activity-log.util';
import { AdminAuditActor } from '../../../common/utils/admin-override.util';
import { withTransaction } from '../../../common/transaction.util';
import { USER_PASSKEYS_SQL } from '../../../database/migrations/1838000000000-UserPasskeys';
import { ErpUser } from '../../user/entities/erp-user.entity';
import { ErpUserService } from '../../user/services/erp-user.service';
import { PasskeyLoginOptionsDto, PasskeyLoginVerifyDto, PasskeyRegisterVerifyDto } from '../dto/passkey.dto';
import { UserPasskey } from '../entities/user-passkey.entity';
import { AuthService } from './auth.service';
import { SupabaseAuthService } from './supabase-auth.service';

type Ceremony = 'register' | 'login';

interface PendingChallenge {
  ceremony: Ceremony;
  /** ERP user the challenge is bound to; null for "any passkey on this device". */
  userId: string | null;
  origin: string;
  rpID: string;
  expiresAt: number;
}

interface PasskeyLoginRow {
  id: string;
  user_id: string;
  public_key: string;
  counter: string;
  transports: string[] | null;
  device_label: string;
  auth_user_id: string;
  email: string;
  status: string;
}

const RP_NAME = 'PWI ERP';
/** How long the phone shows its fingerprint prompt. */
const PROMPT_TIMEOUT_MS = 60_000;
const CHALLENGE_TTL_MS = 2 * 60_000;
const MAX_PENDING_CHALLENGES = 10_000;
const LOGIN_FAILED = 'Fingerprint verification failed. Please try again or use your password.';

@Injectable()
export class WebAuthnService implements OnModuleInit {
  private readonly logger = new Logger(WebAuthnService.name);

  /**
   * Outstanding challenges, each usable once. Kept in this process (like the
   * auth rate-limit buckets) because the database pooler has no sessions and a
   * table write per tap would slow sign-in. Use a shared store before running
   * more than one backend instance.
   */
  private readonly challenges = new Map<string, PendingChallenge>();
  private tableReady: Promise<void> | null = null;

  constructor(
    private readonly configService: ConfigService,
    private readonly userService: ErpUserService,
    private readonly supabaseAuthService: SupabaseAuthService,
    private readonly authService: AuthService,
    @InjectRepository(UserPasskey)
    private readonly passkeyRepository: Repository<UserPasskey>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  /** Checked in the background, so a slow database never delays startup. */
  onModuleInit(): void {
    this.ensureTable().catch(() => undefined);
  }

  /**
   * Creates `user_passkeys` when migration 1838 has not been applied (migrations
   * are run by hand here). Looked up once per process; a failure is retried on
   * the next request.
   */
  private ensureTable(): Promise<void> {
    this.tableReady ??= (async () => {
      const [{ found }] = await this.dataSource.query(`SELECT to_regclass('public.user_passkeys') IS NOT NULL AS found`);
      if (found) return;
      await withTransaction(this.dataSource, (manager) => manager.query(USER_PASSKEYS_SQL));
      this.logger.log('Created the missing user_passkeys table');
    })().catch((error: Error) => {
      this.tableReady = null;
      this.logger.error(`user_passkeys table is not available: ${error.message}`);
      throw new ServiceUnavailableException(
        'Fingerprint login is temporarily unavailable. Please try again shortly or use your password.',
      );
    });
    return this.tableReady;
  }

  // ------------------------------------------------------------------
  // Registration and device list (signed-in user)
  // ------------------------------------------------------------------

  async registrationOptions(req: any): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const { origin, rpID } = this.relyingParty(req);
    await this.ensureTable();
    const user = await this.currentUser(req);
    const existing = await this.passkeyRepository.find({ where: { userId: user.id } });

    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID,
      userID: new Uint8Array(uuidBytes(user.id)),
      userName: user.email,
      userDisplayName: user.displayName || user.email,
      timeout: PROMPT_TIMEOUT_MS,
      attestationType: 'none',
      excludeCredentials: existing.map(toDescriptor),
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'preferred',
        userVerification: 'required',
      },
    });
    this.remember(options.challenge, { ceremony: 'register', userId: user.id, origin, rpID });
    return options;
  }

  async verifyRegistration(req: any, dto: PasskeyRegisterVerifyDto) {
    const user = await this.currentUser(req);
    const { challenge, pending } = this.consume(dto.credential, 'register');
    if (pending.userId !== user.id) {
      throw new BadRequestException('This fingerprint request belongs to another user. Please try again.');
    }

    const result = await verifyRegistrationResponse({
      response: dto.credential,
      expectedChallenge: challenge,
      expectedOrigin: pending.origin,
      expectedRPID: pending.rpID,
      requireUserVerification: true,
    }).catch((error: Error) => {
      this.logger.warn(`Passkey registration rejected for user ${user.id}: ${error.message}`);
      return null;
    });
    if (!result?.verified) {
      throw new BadRequestException('The fingerprint registration could not be verified. Please try again.');
    }

    const { credential, credentialBackedUp } = result.registrationInfo;
    const deviceLabel = dto.deviceLabel?.trim() || 'My Device';

    let saved: UserPasskey;
    try {
      saved = await withTransaction(this.dataSource, async (manager) => {
        const row = await manager.save(
          manager.create(UserPasskey, {
            userId: user.id,
            credentialId: credential.id,
            publicKey: Buffer.from(credential.publicKey).toString('base64url'),
            counter: credential.counter,
            transports: credential.transports ?? null,
            deviceLabel,
          }),
        );
        await recordActivityLog(manager, {
          actor: this.actorFor(req, user),
          action: 'PASSKEY_REGISTERED',
          targetType: 'USER_PASSKEY',
          targetId: row.id,
          targetName: deviceLabel,
          details:
            `Registered "${deviceLabel}" for fingerprint login` +
            (credentialBackedUp ? ' (passkey is synced to the cloud account on the device)' : ''),
        });
        return row;
      });
    } catch (error: any) {
      if ((error?.driverError?.code ?? error?.code) === '23505') {
        throw new ConflictException('This device is already registered.');
      }
      throw error;
    }

    const [department] = user.defaultDepartmentId
      ? await this.dataSource.query(`SELECT name FROM departments WHERE id = $1`, [user.defaultDepartmentId])
      : [];

    return {
      passkey: toPublicPasskey(saved),
      // Non-sensitive card details the device keeps for the Quick Shift switcher.
      enrollment: {
        userId: user.id,
        fullName: user.displayName || user.email,
        roleName: user.userRoles?.[0]?.role?.name ?? null,
        departmentName: department?.name ?? null,
        credentialId: saved.credentialId,
        deviceLabel,
      },
    };
  }

  async list(req: any) {
    await this.ensureTable();
    const user = await this.currentUser(req);
    const rows = await this.passkeyRepository.find({ where: { userId: user.id }, order: { createdAt: 'DESC' } });
    return rows.map(toPublicPasskey);
  }

  async revoke(req: any, id: string): Promise<void> {
    const user = await this.currentUser(req);
    await withTransaction(this.dataSource, async (manager) => {
      const row = await manager.findOne(UserPasskey, { where: { id, userId: user.id } });
      if (!row) throw new NotFoundException('Registered device not found');
      await manager.delete(UserPasskey, { id: row.id });
      await recordActivityLog(manager, {
        actor: this.actorFor(req, user),
        action: 'PASSKEY_REVOKED',
        targetType: 'USER_PASSKEY',
        targetId: row.id,
        targetName: row.deviceLabel,
        details: `Removed "${row.deviceLabel}" from fingerprint login`,
      });
    });
  }

  // ------------------------------------------------------------------
  // Sign-in (public)
  // ------------------------------------------------------------------

  async loginOptions(req: any, dto: PasskeyLoginOptionsDto): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const { origin, rpID } = this.relyingParty(req);
    await this.ensureTable();
    const credentialIds = dto.credentialIds?.length ? dto.credentialIds : null;

    let allowed: UserPasskey[] = [];
    if (dto.userId || credentialIds) {
      const query = this.passkeyRepository.createQueryBuilder('p');
      if (dto.userId) query.andWhere('p.userId = :userId', { userId: dto.userId });
      if (credentialIds) query.andWhere('p.credentialId IN (:...credentialIds)', { credentialIds });
      allowed = await query.getMany();
      if (!allowed.length) {
        throw new NotFoundException({
          statusCode: 404,
          code: 'PASSKEY_NOT_REGISTERED',
          message: 'Fingerprint login is no longer registered for this user on this device. Please sign in with your password.',
        });
      }
    }

    const options = await generateAuthenticationOptions({
      rpID,
      timeout: PROMPT_TIMEOUT_MS,
      userVerification: 'required',
      allowCredentials: allowed.map(toDescriptor),
    });
    this.remember(options.challenge, { ceremony: 'login', userId: dto.userId ?? null, origin, rpID });
    return options;
  }

  async verifyLogin(req: any, dto: PasskeyLoginVerifyDto) {
    const { credential } = dto;
    const { challenge, pending } = this.consume(credential, 'login');

    const [passkey]: PasskeyLoginRow[] = await this.dataSource.query(
      `SELECT p.id, p.user_id, p.public_key, p.counter, p.transports, p.device_label,
              u.auth_user_id, u.email, u.status
         FROM user_passkeys p
         JOIN erp_users u ON u.id = p.user_id
        WHERE p.credential_id = $1`,
      [String(credential.id ?? '')],
    );
    if (!passkey) {
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'PASSKEY_NOT_REGISTERED',
        message: 'This fingerprint login is not registered in the ERP. Please sign in with your password.',
      });
    }

    const verified = await this.verifyAssertion(credential, challenge, pending, passkey);
    if (!verified) throw new UnauthorizedException(LOGIN_FAILED);
    if (passkey.status !== 'ACTIVE') throw new UnauthorizedException('User account is inactive');

    const session = await this.supabaseAuthService.createSessionForVerifiedUser(passkey.auth_user_id);

    // One statement: the counter and its audit row are saved together in a
    // single round trip. The counter condition rejects a concurrent reuse.
    const logged = await this.dataSource.query(
      `WITH used AS (
         UPDATE user_passkeys SET counter = $2::bigint, last_used_at = now()
          WHERE id = $1::uuid AND counter = $3::bigint
         RETURNING id, user_id, device_label
       )
       INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details, ip_address, user_agent)
       SELECT used.user_id, $4::varchar, 'PASSKEY_LOGIN', 'USER_PASSKEY', used.id::text, used.device_label,
              'Signed in with fingerprint on "' || used.device_label || '"', $5::varchar, $6::text
         FROM used
       RETURNING id`,
      [
        passkey.id,
        verified.newCounter,
        passkey.counter,
        passkey.email,
        clientIp(req),
        auditActorFromRequest(req).userAgent ?? null,
      ],
    );
    if (!logged.length) throw new UnauthorizedException(LOGIN_FAILED);

    return this.authService.buildLoginResponse(session);
  }

  private async verifyAssertion(
    credential: AuthenticationResponseJSON,
    challenge: string,
    pending: PendingChallenge,
    passkey: PasskeyLoginRow,
  ): Promise<{ newCounter: number } | null> {
    // The card tapped on a shared phone and the key that answered must be the same user.
    if (pending.userId && pending.userId !== passkey.user_id) {
      this.logger.warn(`Passkey login rejected: challenge for ${pending.userId}, answered by ${passkey.user_id}`);
      return null;
    }
    const userHandle = credential.response?.userHandle;
    if (userHandle && !Buffer.from(String(userHandle), 'base64url').equals(uuidBytes(passkey.user_id))) {
      this.logger.warn(`Passkey login rejected: user handle mismatch for passkey ${passkey.id}`);
      return null;
    }
    try {
      const { verified, authenticationInfo } = await verifyAuthenticationResponse({
        response: credential,
        expectedChallenge: challenge,
        expectedOrigin: pending.origin,
        expectedRPID: pending.rpID,
        requireUserVerification: true,
        credential: {
          id: credential.id,
          publicKey: new Uint8Array(Buffer.from(passkey.public_key, 'base64url')),
          counter: Number(passkey.counter),
          transports: (passkey.transports ?? undefined) as AuthenticatorTransportFuture[] | undefined,
        },
      });
      return verified ? { newCounter: authenticationInfo.newCounter } : null;
    } catch (error: any) {
      this.logger.warn(`Passkey login rejected for user ${passkey.user_id}: ${error.message}`);
      return null;
    }
  }

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------

  private async currentUser(req: any): Promise<ErpUser> {
    const user = await this.userService.findByAuthUserId(req.user.id);
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('User account is invalid or inactive');
    return user;
  }

  private actorFor(req: any, user: ErpUser): AdminAuditActor {
    return { ...auditActorFromRequest(req), userId: user.id, email: user.email, ipAddress: clientIp(req) };
  }

  /**
   * The web origin making the request, and the domain its passkeys belong to.
   *
   * The frontend and the API run on different hosts, so this comes from the
   * browser's `Origin` header, accepted only when it is FRONTEND_URL, listed in
   * WEBAUTHN_ORIGINS (comma separated), or the API's own https host. Localhost
   * works outside production. WEBAUTHN_RP_ID may widen the domain to a parent
   * (e.g. `example.com` for `erp.example.com`).
   */
  private relyingParty(req: any): { origin: string; rpID: string } {
    const origin = originOf(req.headers?.origin);
    if (!origin) {
      throw new BadRequestException('Fingerprint login needs a browser request with a valid Origin header.');
    }
    const { protocol, hostname, host } = new URL(origin);
    const isLocalhost = hostname === 'localhost' || hostname.endsWith('.localhost');

    const configured = [
      this.configService.get<string>('FRONTEND_URL', 'http://localhost:3000'),
      ...this.configService.get<string>('WEBAUTHN_ORIGINS', '').split(','),
    ].map(originOf);
    const isLocalDev = isLocalhost && this.configService.get<string>('NODE_ENV') !== 'production';
    const isSameHost = protocol === 'https:' && host === req.headers?.host;

    if (!isLocalDev && !isSameHost && !configured.includes(origin)) {
      this.logger.warn(`Passkey request from an origin that is not allowed: ${origin}`);
      throw new BadRequestException('Fingerprint login is not enabled for this web address.');
    }
    // Browsers only allow passkeys on secure domain names, never on IP addresses.
    if ((protocol !== 'https:' && !isLocalhost) || isIP(hostname.replace(/^\[|\]$/g, ''))) {
      throw new BadRequestException('Fingerprint login requires an HTTPS web address.');
    }

    const parent = this.configService.get<string>('WEBAUTHN_RP_ID', '').trim().toLowerCase();
    const useParent = parent && (hostname === parent || hostname.endsWith(`.${parent}`));
    return { origin, rpID: useParent ? parent : hostname };
  }

  private remember(challenge: string, entry: Omit<PendingChallenge, 'expiresAt'>): void {
    const now = Date.now();
    // Insertion order is expiry order, so stop at the first entry still valid.
    for (const [key, value] of this.challenges) {
      if (value.expiresAt > now && this.challenges.size < MAX_PENDING_CHALLENGES) break;
      this.challenges.delete(key);
    }
    this.challenges.set(challenge, { ...entry, expiresAt: now + CHALLENGE_TTL_MS });
  }

  /** Looks up the challenge the device signed and removes it, so it works once only. */
  private consume(
    credential: { response?: { clientDataJSON?: unknown } },
    ceremony: Ceremony,
  ): { challenge: string; pending: PendingChallenge } {
    let challenge: string;
    try {
      const clientData = Buffer.from(String(credential.response?.clientDataJSON ?? ''), 'base64url').toString('utf8');
      challenge = String(JSON.parse(clientData).challenge);
    } catch {
      throw new BadRequestException('Invalid fingerprint response.');
    }
    const pending = this.challenges.get(challenge);
    this.challenges.delete(challenge);
    if (!pending || pending.ceremony !== ceremony || pending.expiresAt <= Date.now()) {
      throw new BadRequestException('The fingerprint request has expired. Please try again.');
    }
    return { challenge, pending };
  }
}

function originOf(value: unknown): string | null {
  try {
    const url = new URL(String(value ?? '').trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

function uuidBytes(uuid: string): Buffer {
  return Buffer.from(uuid.replace(/-/g, ''), 'hex');
}

/** `req.ip` follows the configured proxy trust, unlike the raw X-Forwarded-For header. */
function clientIp(req: any): string | null {
  return req?.ip ? String(req.ip).slice(0, 45) : null;
}

function toDescriptor(passkey: UserPasskey) {
  return {
    id: passkey.credentialId,
    transports: (passkey.transports ?? undefined) as AuthenticatorTransportFuture[] | undefined,
  };
}

function toPublicPasskey(passkey: UserPasskey) {
  return {
    id: passkey.id,
    credentialId: passkey.credentialId,
    deviceLabel: passkey.deviceLabel,
    lastUsedAt: passkey.lastUsedAt ?? null,
    createdAt: passkey.createdAt,
  };
}
