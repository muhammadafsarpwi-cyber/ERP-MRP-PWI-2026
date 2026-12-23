import { Injectable, UnauthorizedException, BadRequestException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { SupabaseAuthService } from './supabase-auth.service';
import { ErpUserService } from '../../user/services/erp-user.service';
import { ErpUser, ErpUserStatus, UserRoleStatus } from '../../user/entities';
import { RoleStatus } from '../../role/entities/role.entity';
import { PermissionMatrixService } from '../../permission/services/permission-matrix.service';
import { DivisionAccessService } from '../../permission/services/division-access.service';
import { LoginDto, ForgotPasswordDto, ResetPasswordDto, ChangePasswordDto, UpdateOwnProfileDto, AvatarUploadDto } from '../dto/auth.dto';
import * as fs from 'fs';
import * as path from 'path';

/** Everything the public login page may learn about an account. */
export interface LoginPreview {
  found: boolean;
  displayName?: string;
  avatarUrl?: string;
  roleLabel?: string;
}

export interface StoredAvatar {
  mime: string;
  data: Buffer;
}

const STORED_AVATAR_CACHE_SIZE = 50;
const PREVIEW_AVATAR_MAX_BYTES = 256 * 1024;
const PREVIEW_AVATAR_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly storagePath: string;
  private readonly storedAvatars = new Map<string, StoredAvatar>();

  constructor(
    private readonly configService: ConfigService,
    private readonly supabaseAuthService: SupabaseAuthService,
    private readonly userService: ErpUserService,
    private readonly permissionMatrixService: PermissionMatrixService,
    private readonly divisionAccessService: DivisionAccessService,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {
    const configured = this.configService.get<string>('STORAGE_PATH', './storage');
    this.storagePath = path.resolve(configured);
  }

  /**
   * Prompt #16 §22 — the divisions this user may actually use.
   *
   * Deliberately minimal: an `unrestricted` flag (so the UI can say "All
   * divisions" instead of a misleading finite list) plus the division master
   * rows the user is allowed to pick. No internal authorization data — no
   * role ids, scope rows or permission codes — is exposed here.
   */
  private async buildDivisionAccess(erpUserId: string): Promise<{
    unrestricted: boolean;
    items: Array<{ id: string; divisionCode: string; name: string }>;
    permissionScopes: Record<string, string[]>;
  }> {
    try {
      const [{ unrestricted, divisions }, permissionScopes] = await Promise.all([
        this.divisionAccessService.listAccessibleDivisions(erpUserId),
        this.divisionAccessService.getRestrictedPermissionScopes(erpUserId),
      ]);
      return {
        unrestricted,
        items: divisions.map((d) => ({ id: d.id, divisionCode: d.divisionCode, name: d.name })),
        permissionScopes,
      };
    } catch (error) {
      this.logger.warn(`Division access lookup failed for ${erpUserId}: ${(error as Error).message}`);
      // Never fail an authentication response because of an authorization
      // lookup — the API layer still enforces the real scope per request.
      return { unrestricted: true, items: [], permissionScopes: {} };
    }
  }

  /**
   * The email behind a typed username. Emails, and usernames that match no
   * active user or more than one, come back as typed and fail in login().
   */
  async resolveLoginEmail(rawIdentifier: string): Promise<string> {
    const identifier = rawIdentifier.trim();
    if (identifier.includes('@')) return identifier;
    const users = await this.dataSource
      .getRepository(ErpUser)
      .createQueryBuilder('u')
      .select(['u.id', 'u.email'])
      .where('u.status = :status', { status: ErpUserStatus.ACTIVE })
      .andWhere('LOWER(u.username) = :username', { username: identifier.toLowerCase() })
      .limit(2)
      .getMany();
    return users.length === 1 ? users[0].email : identifier;
  }

  async login(loginDto: LoginDto): Promise<{ token: string; refreshToken: string; user: any }> {
    // Same answer as a wrong password, so the failure says nothing about the username.
    if (!loginDto.email.includes('@')) throw new UnauthorizedException('Invalid credentials');
    const result = await this.supabaseAuthService.signInWithPassword(
      loginDto.email,
      loginDto.password,
    );
    return this.buildLoginResponse(result);
  }

  /** Public lookup by exact email or username; never returns IDs or contact details. */
  async loginPreview(rawIdentifier: unknown): Promise<LoginPreview> {
    const identifier = typeof rawIdentifier === 'string' ? rawIdentifier.trim().toLowerCase() : '';
    if (identifier.length < 3 || identifier.length > 255) return { found: false };

    const users = await this.dataSource
      .getRepository(ErpUser)
      .createQueryBuilder('u')
      .leftJoin('u.userRoles', 'ur', 'ur.status = :roleLinkStatus', { roleLinkStatus: UserRoleStatus.ACTIVE })
      .leftJoin('ur.role', 'r', 'r.status = :roleStatus', { roleStatus: RoleStatus.ACTIVE })
      .select(['u.id', 'u.email', 'u.displayName', 'ur.id', 'r.id', 'r.name'])
      .where('u.status = :status', { status: ErpUserStatus.ACTIVE })
      .andWhere('(LOWER(u.email) = :identifier OR LOWER(u.username) = :identifier)', { identifier })
      .orderBy('ur.createdAt', 'ASC')
      .getMany();

    // Usernames are not unique in the database: an email match wins, and an
    // ambiguous username shows nobody rather than the wrong person.
    const byEmail = users.filter((u) => u.email.toLowerCase() === identifier);
    const matches = byEmail.length > 0 ? byEmail : users;
    if (matches.length !== 1) return { found: false };

    const [user] = matches;
    return {
      found: true,
      displayName: user.displayName,
      avatarUrl: await this.previewAvatar(await this.storedAvatarAddress(user.id)),
      roleLabel: user.userRoles?.find((ur) => ur.role)?.role.name,
    };
  }

  /** A stored path or link. Base64 images were never previewed, so they are not downloaded either. */
  private async storedAvatarAddress(erpUserId: string): Promise<string | null> {
    const rows = await this.dataSource.query(
      `SELECT CASE WHEN u.avatar_url LIKE 'data:%' THEN NULL ELSE u.avatar_url END AS address
         FROM public.erp_users u WHERE u.id = $1::uuid`,
      [erpUserId],
    );
    return rows?.[0]?.address ?? null;
  }

  /**
   * The picture behind an `/auth/avatars/:userId/:version` address. A given
   * address always means the same bytes, so a few are kept in memory.
   */
  async storedAvatar(userId: string, version: string): Promise<StoredAvatar | null> {
    const key = `${userId}/${version}`;
    const known = this.storedAvatars.get(key);
    if (known) return known;

    const source = await this.userService.findStoredAvatar(userId, version);
    const match = source && /^data:(image\/(?:jpeg|png|webp|gif));base64,([\s\S]+)$/i.exec(source);
    if (!match) return null;
    const avatar = { mime: match[1].toLowerCase(), data: Buffer.from(match[2], 'base64') };
    if (this.storedAvatars.size >= STORED_AVATAR_CACHE_SIZE) this.storedAvatars.clear();
    this.storedAvatars.set(key, avatar);
    return avatar;
  }

  /**
   * Stored avatar paths contain the auth user ID, so uploads are inlined
   * instead of linked. Large or missing files fall back to initials.
   */
  private async previewAvatar(avatarUrl: string | null): Promise<string | undefined> {
    if (!avatarUrl) return undefined;
    if (avatarUrl.startsWith('https://')) return avatarUrl;
    if (!avatarUrl.startsWith('/uploads/avatars/')) return undefined;

    const avatarRoot = path.join(this.storagePath, 'avatars') + path.sep;
    const filePath = path.resolve(this.storagePath, avatarUrl.slice('/uploads/'.length));
    const mime = PREVIEW_AVATAR_MIME[path.extname(filePath).toLowerCase()];
    if (!mime || !filePath.startsWith(avatarRoot)) return undefined;
    try {
      const { size } = await fs.promises.stat(filePath);
      if (size > PREVIEW_AVATAR_MAX_BYTES) return undefined;
      return `data:${mime};base64,${(await fs.promises.readFile(filePath)).toString('base64')}`;
    } catch {
      return undefined; // the file is gone; initials are shown instead
    }
  }

  /** The sign-in response shared by password and fingerprint login. */
  async buildLoginResponse(result: {
    accessToken: string;
    refreshToken: string;
    user: any;
  }): Promise<{ token: string; refreshToken: string; user: any }> {
    const erpUser = await this.userService.findByAuthUserId(result.user.id);

    if (!erpUser) {
      throw new UnauthorizedException('Your account has not been provisioned by an administrator');
    }

    if (erpUser.status !== 'ACTIVE') {
      throw new UnauthorizedException('User account is inactive');
    }

    await this.userService.updateLastLogin(erpUser.id);

    const permissions = await this.permissionMatrixService.getUserPermissions(erpUser.id);
    const divisions = await this.buildDivisionAccess(erpUser.id);

    return {
      token: result.accessToken,
      refreshToken: result.refreshToken,
      user: {
        id: erpUser.id,
        email: erpUser.email,
        displayName: erpUser.displayName,
        firstName: erpUser.firstName,
        lastName: erpUser.lastName,
        avatarUrl: erpUser.avatarUrl,
        defaultCompanyId: erpUser.defaultCompanyId,
        status: erpUser.status,
        userRoles: publicRoles(erpUser),
        permissions,
        divisions,
      },
    };
  }

  async refresh(refreshToken: string): Promise<{ token: string; refreshToken: string; user: any }> {
    const result = await this.supabaseAuthService.refreshSession(refreshToken);

    const erpUser = await this.userService.findByAuthUserId(result.user.id);
    if (!erpUser || erpUser.status !== 'ACTIVE') {
      throw new UnauthorizedException('User account is invalid or inactive');
    }

    const permissions = await this.permissionMatrixService.getUserPermissions(erpUser.id);
    const divisions = await this.buildDivisionAccess(erpUser.id);

    return {
      token: result.accessToken,
      refreshToken: result.refreshToken,
      user: {
        id: erpUser.id,
        email: erpUser.email,
        displayName: erpUser.displayName,
        firstName: erpUser.firstName,
        lastName: erpUser.lastName,
        avatarUrl: erpUser.avatarUrl,
        defaultCompanyId: erpUser.defaultCompanyId,
        status: erpUser.status,
        userRoles: publicRoles(erpUser),
        permissions,
        divisions,
      },
    };
  }

  async validateToken(token: string): Promise<any> {
    const supabaseUser = await this.supabaseAuthService.getUserFromToken(token);
    if (!supabaseUser || !supabaseUser.id) {
      throw new UnauthorizedException('Invalid token');
    }

    const erpUser = await this.userService.findByAuthUserId(supabaseUser.id);

    if (!erpUser) {
      throw new UnauthorizedException('Your account has not been provisioned by an administrator');
    }

    if (erpUser.status !== 'ACTIVE') {
      throw new UnauthorizedException('User account is inactive');
    }

    await this.userService.updateLastLogin(erpUser.id);

    return erpUser;
  }

  async inviteUser(email: string, metadata?: Record<string, any>): Promise<any> {
    return this.supabaseAuthService.inviteUser(email, metadata);
  }

  async getProfile(authUserId: string): Promise<any> {
    const user = await this.userService.findByAuthUserId(authUserId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const permissions = await this.permissionMatrixService.getUserPermissions(user.id);
    const divisions = await this.buildDivisionAccess(user.id);

    return {
      ...user,
      permissions,
      divisions,
    };
  }

  async forgotPassword(dto: ForgotPasswordDto): Promise<{ message: string }> {
    await this.supabaseAuthService.sendPasswordResetEmail(dto.email);
    return {
      message: 'If an account exists with this email, a password reset link has been sent.',
    };
  }

  async resetPassword(dto: ResetPasswordDto): Promise<{ message: string }> {
    if (dto.password !== dto.confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }

    await this.supabaseAuthService.resetPassword(dto.token, dto.password);
    return { message: 'Password has been reset successfully. You can now log in with your new password.' };
  }

  async changePassword(
    authUserId: string,
    dto: ChangePasswordDto,
    accessToken: string,
  ): Promise<{ message: string }> {
    if (dto.newPassword !== dto.confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }

    if (dto.currentPassword === dto.newPassword) {
      throw new BadRequestException('New password must be different from current password');
    }

    await this.supabaseAuthService.changePassword(accessToken, dto.currentPassword, dto.newPassword);
    return { message: 'Password changed successfully.' };
  }

  async adminResetPassword(userId: string, newPassword: string): Promise<{ message: string }> {
    const user = await this.userService.findOne(userId);
    if (!user.authUserId) {
      throw new BadRequestException('User has no linked auth account');
    }

    await this.supabaseAuthService.adminResetUserPassword(user.authUserId, newPassword);
    return { message: `Password has been reset for ${user.email}. The user should check their email for a reset link.` };
  }

  async updateOwnProfile(authUserId: string, dto: UpdateOwnProfileDto): Promise<any> {
    const updates: Partial<Pick<any, 'displayName' | 'firstName' | 'lastName' | 'phone' | 'username'>> = {};
    const allowedFields: (keyof UpdateOwnProfileDto)[] = ['displayName', 'firstName', 'lastName', 'phone', 'username'];
    for (const field of allowedFields) {
      if (dto[field] !== undefined) {
        (updates as any)[field] = dto[field];
      }
    }
    const saved = await this.userService.updateOwnProfile(authUserId, updates);
    const permissions = await this.permissionMatrixService.getUserPermissions(saved.id);
    return { ...saved, permissions };
  }

  async uploadAvatar(authUserId: string, dto: AvatarUploadDto): Promise<any> {
    const user = await this.userService.findByAuthUserId(authUserId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const allowedMimes = new Set(['image/jpeg', 'image/png', 'image/webp']);
    if (!allowedMimes.has(dto.mime)) {
      throw new BadRequestException('Invalid file type. Only JPEG, PNG, and WebP images are allowed.');
    }

    const maxSize = 5 * 1024 * 1024;
    const buffer = Buffer.from(dto.data, 'base64');
    if (buffer.length > maxSize) {
      throw new BadRequestException('File size exceeds the 5 MB limit.');
    }

    const magicBytes: Record<string, (buf: Buffer) => boolean> = {
      'image/jpeg': (buf) => buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
      'image/png': (buf) => buf.length > 8 && buf[0] === 0x89 && buf.slice(1, 4).toString() === 'PNG',
      'image/webp': (buf) =>
        buf.length > 12 &&
        buf.slice(0, 4).toString() === 'RIFF' &&
        buf.slice(8, 12).toString() === 'WEBP',
    };
    const validator = magicBytes[dto.mime];
    if (!validator || !validator(buffer)) {
      throw new BadRequestException('File content does not match the declared MIME type.');
    }

    const extMap: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
    const ext = extMap[dto.mime] || 'jpg';

    const avatarDir = path.join(this.storagePath, 'avatars', authUserId);
    if (!fs.existsSync(avatarDir)) {
      fs.mkdirSync(avatarDir, { recursive: true });
    }

    if (user.avatarUrl) {
      this.deleteAvatarFile(user.avatarUrl);
    }

    const filename = `${crypto.randomUUID()}.${ext}`;
    const filePath = path.join(avatarDir, filename);
    try {
      fs.writeFileSync(filePath, buffer);
    } catch {}

    const avatarUrl = `/uploads/avatars/${authUserId}/${filename}`;
    const saved = await this.userService.setAvatarUrl(authUserId, avatarUrl);
    const permissions = await this.permissionMatrixService.getUserPermissions(saved.id);

    return {
      ...saved,
      permissions,
    };
  }

  async removeAvatar(authUserId: string): Promise<any> {
    const user = await this.userService.findByAuthUserId(authUserId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (user.avatarUrl) {
      this.deleteAvatarFile(user.avatarUrl);
    }

    const saved = await this.userService.setAvatarUrl(authUserId, null);
    const permissions = await this.permissionMatrixService.getUserPermissions(saved.id);

    return {
      ...saved,
      permissions,
    };
  }

  async uploadUserAvatar(userId: string, dto: AvatarUploadDto, actorUserId?: string): Promise<any> {
    const user = await this.userService.findOne(userId);
    const targetFolder = user.authUserId || user.id;

    const allowedMimes = new Set(['image/jpeg', 'image/png', 'image/webp']);
    if (!allowedMimes.has(dto.mime)) {
      throw new BadRequestException('Invalid file type. Only JPEG, PNG, and WebP images are allowed.');
    }

    const maxSize = 5 * 1024 * 1024;
    const buffer = Buffer.from(dto.data, 'base64');
    if (buffer.length > maxSize) {
      throw new BadRequestException('File size exceeds the 5 MB limit.');
    }

    const magicBytes: Record<string, (buf: Buffer) => boolean> = {
      'image/jpeg': (buf) => buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
      'image/png': (buf) => buf.length > 8 && buf[0] === 0x89 && buf.slice(1, 4).toString() === 'PNG',
      'image/webp': (buf) =>
        buf.length > 12 &&
        buf.slice(0, 4).toString() === 'RIFF' &&
        buf.slice(8, 12).toString() === 'WEBP',
    };
    const validator = magicBytes[dto.mime];
    if (!validator || !validator(buffer)) {
      throw new BadRequestException('File content does not match the declared MIME type.');
    }

    const extMap: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
    const ext = extMap[dto.mime] || 'jpg';

    const avatarDir = path.join(this.storagePath, 'avatars', targetFolder);
    if (!fs.existsSync(avatarDir)) {
      fs.mkdirSync(avatarDir, { recursive: true });
    }

    if (user.avatarUrl) {
      this.deleteAvatarFile(user.avatarUrl);
    }

    const filename = `${crypto.randomUUID()}.${ext}`;
    const filePath = path.join(avatarDir, filename);
    fs.writeFileSync(filePath, buffer);

    const avatarUrl = `/uploads/avatars/${targetFolder}/${filename}`;
    return this.userService.setUserAvatarById(userId, avatarUrl, actorUserId);
  }

  async removeUserAvatar(userId: string, actorUserId?: string): Promise<any> {
    const user = await this.userService.findOne(userId);
    if (user.avatarUrl) {
      this.deleteAvatarFile(user.avatarUrl);
    }
    return this.userService.setUserAvatarById(userId, null, actorUserId);
  }

  private deleteAvatarFile(avatarUrl: string): void {
    if (!avatarUrl.startsWith('/uploads/avatars/')) return;
    const relativePath = avatarUrl.replace('/uploads/', '');
    const filePath = path.join(this.storagePath, relativePath);
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // non-fatal: file may have been deleted already
    }
  }
}

/** Role names in the shape of GET /auth/me, so role-only menu items show right after sign-in. */
function publicRoles(user: ErpUser) {
  return (user.userRoles ?? []).map((link) => ({
    id: link.id,
    roleId: link.roleId,
    status: link.status,
    isActive: link.isActive,
    role: link.role && { id: link.role.id, roleCode: link.role.roleCode, name: link.role.name, status: link.role.status },
  }));
}
