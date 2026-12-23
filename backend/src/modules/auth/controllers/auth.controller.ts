import { Controller, Get, Post, Patch, Delete, Body, Param, Query, Header, ParseUUIDPipe, UseGuards, Request, Response, HttpCode, HttpStatus, BadRequestException, NotFoundException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server';
import { AuthService, LoginPreview } from '../services/auth.service';
import { WebAuthnService } from '../services/webauthn.service';
import { AuthSessionService } from '../services/auth-session.service';
import { SupabaseAuthService } from '../services/supabase-auth.service';
import { LoginAttemptService } from '../services/login-attempt.service';
import { SupabaseJwtGuard } from '../guards/supabase-jwt.guard';
import { Public } from '../decorators/public.decorator';
import { AuthRateLimitGuard, AuthRateLimitProfileName } from '../guards/auth-rate-limit.guard';
import { LoginDto, ForgotPasswordDto, ResetPasswordDto, ChangePasswordDto, UpdateOwnProfileDto, AvatarUploadDto } from '../dto/auth.dto';
import { LogoutDto } from '../dto/session-audit.dto';
import { PasskeyLoginOptionsDto, PasskeyLoginVerifyDto, PasskeyRegisterVerifyDto } from '../dto/passkey.dto';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly webAuthnService: WebAuthnService,
    private readonly loginAttempts: LoginAttemptService,
    private readonly sessions: AuthSessionService,
    private readonly supabaseAuthService: SupabaseAuthService,
  ) {}

  @Post('login')
  @Public()
  @UseGuards(AuthRateLimitGuard)
  @ApiOperation({ summary: 'Login with email or username and password' })
  @ApiResponse({ status: 200, description: 'Login successful, returns JWT token and user' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  @ApiResponse({ status: 429, description: 'Too many failed attempts; 5-minute cooldown' })
  async login(@Request() req: any, @Body() loginDto: LoginDto) {
    // Resolve first, so guesses by username and by email share one failed-login limit.
    const email = await this.authService.resolveLoginEmail(loginDto.email);
    const session = await this.loginAttempts.run(req, 'password', email, () => this.authService.login({ ...loginDto, email }));
    await this.sessions.recordLogin(req, session, 'PASSWORD');
    return session;
  }

  @Get('login-preview')
  @Public()
  @AuthRateLimitProfileName('preview')
  @UseGuards(AuthRateLimitGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Name, avatar and role shown on the login page for an exact email or username' })
  @ApiResponse({ status: 200, description: 'Preview, or { found: false } when nothing matches' })
  @ApiResponse({ status: 429, description: 'Too many lookups from this address' })
  async loginPreview(@Query('identifier') identifier?: unknown): Promise<LoginPreview> {
    return this.authService.loginPreview(identifier);
  }

  @Post('refresh')
  @Public()
  @AuthRateLimitProfileName('refresh')
  @UseGuards(AuthRateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh access token' })
  @ApiResponse({ status: 200, description: 'Token refreshed successfully' })
  @ApiResponse({ status: 401, description: 'Invalid refresh token' })
  async refresh(@Request() req: any, @Body('refreshToken') refreshToken: string) {
    if (!refreshToken) {
      throw new BadRequestException('refreshToken is required');
    }
    const session = await this.authService.refresh(refreshToken);
    await this.sessions.continueSession(req, session);
    return session;
  }

  @Post('logout')
  @Public()
  @AuthRateLimitProfileName('refresh')
  @UseGuards(AuthRateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'End the current session; its tokens stop working. Always succeeds' })
  async logout(@Request() req: any, @Body() dto: LogoutDto) {
    const accessToken = /^Bearer (\S+)$/i.exec(req.headers?.authorization ?? '')?.[1];
    const verified = await this.supabaseAuthService.verifiedTokenForSignOut(accessToken, dto?.refreshToken);
    if (verified) await this.sessions.recordLogout(req, verified, dto?.reason ?? 'LOGOUT');
    return { success: true };
  }

  /**
   * An `<img>` cannot send a token, so this is public like `/uploads/avatars`.
   * The version is the md5 of the image itself, known only to someone who was
   * already given the address, and it changes with every new picture.
   */
  @Get('avatars/:userId/:version')
  @Public()
  @ApiOperation({ summary: 'Profile picture stored in the database' })
  @ApiResponse({ status: 200, description: 'The image, cacheable for a year' })
  @ApiResponse({ status: 404, description: 'No such picture' })
  async storedAvatar(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('version') version: string,
    @Response() res: any,
  ): Promise<void> {
    const avatar = /^[0-9a-f]{32}$/.test(version) ? await this.authService.storedAvatar(userId, version) : null;
    if (!avatar) throw new NotFoundException('Avatar not found');
    res.setHeader('Content-Type', avatar.mime);
    res.setHeader('Content-Length', avatar.data.length);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(avatar.data);
  }

  @Get('me')
  @UseGuards(SupabaseJwtGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get current user profile' })
  @ApiResponse({ status: 200, description: 'User profile returned' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getProfile(@Request() req: any) {
    const user = await this.authService.getProfile(req.user.id);
    return { success: true, data: user };
  }

  @Patch('me')
  @UseGuards(SupabaseJwtGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update current user profile' })
  @ApiResponse({ status: 200, description: 'User profile updated' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async updateProfile(@Request() req: any, @Body() dto: UpdateOwnProfileDto) {
    const user = await this.authService.updateOwnProfile(req.user.id, dto);
    return { success: true, data: user, message: 'Profile updated successfully' };
  }

  @Post('me/avatar')
  @UseGuards(SupabaseJwtGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Upload current user avatar image' })
  @ApiResponse({ status: 200, description: 'Avatar uploaded successfully' })
  @ApiResponse({ status: 400, description: 'Invalid file type or size' })
  async uploadAvatar(@Request() req: any, @Body() dto: AvatarUploadDto) {
    const user = await this.authService.uploadAvatar(req.user.id, dto);
    return { success: true, data: user, message: 'Avatar updated successfully' };
  }

  @Delete('me/avatar')
  @UseGuards(SupabaseJwtGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove current user avatar' })
  @ApiResponse({ status: 200, description: 'Avatar removed successfully' })
  async removeAvatar(@Request() req: any) {
    const user = await this.authService.removeAvatar(req.user.id);
    return { success: true, data: user, message: 'Avatar removed successfully' };
  }

  @Post('forgot-password')
  @Public()
  @UseGuards(AuthRateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send password reset email' })
  @ApiResponse({ status: 200, description: 'Reset email sent (or email not found — same response for security)' })
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto);
  }

  @Post('reset-password')
  @Public()
  @UseGuards(AuthRateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reset password using token from email' })
  @ApiResponse({ status: 200, description: 'Password reset successfully' })
  @ApiResponse({ status: 400, description: 'Invalid token or password mismatch' })
  async resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto);
  }

  @Post('change-password')
  @UseGuards(SupabaseJwtGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Change password for authenticated user' })
  @ApiResponse({ status: 200, description: 'Password changed successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized or incorrect current password' })
  async changePassword(@Request() req: any, @Body() dto: ChangePasswordDto) {
    const authHeader = req.headers.authorization;
    const accessToken = authHeader?.replace('Bearer ', '');
    return this.authService.changePassword(req.user.id, dto, accessToken);
  }

  @Post('passkeys/register/options')
  @UseGuards(SupabaseJwtGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Start registering this device for fingerprint login' })
  async passkeyRegisterOptions(
    @Request() req: any,
  ): Promise<{ success: boolean; data: PublicKeyCredentialCreationOptionsJSON }> {
    return { success: true, data: await this.webAuthnService.registrationOptions(req) };
  }

  @Post('passkeys/register/verify')
  @UseGuards(SupabaseJwtGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify and save this device for fingerprint login' })
  async passkeyRegisterVerify(@Request() req: any, @Body() dto: PasskeyRegisterVerifyDto) {
    const data = await this.webAuthnService.verifyRegistration(req, dto);
    return { success: true, data, message: 'Fingerprint login is ready on this device' };
  }

  @Get('passkeys')
  @UseGuards(SupabaseJwtGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List registered biometric devices of the current user' })
  async listPasskeys(@Request() req: any) {
    return { success: true, data: await this.webAuthnService.list(req) };
  }

  @Delete('passkeys/:id')
  @UseGuards(SupabaseJwtGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a registered biometric device of the current user' })
  async revokePasskey(@Request() req: any, @Param('id', ParseUUIDPipe) id: string) {
    await this.webAuthnService.revoke(req, id);
    return { success: true, message: 'Device removed from fingerprint login' };
  }

  @Post('passkeys/login/options')
  @Public()
  @UseGuards(AuthRateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Start a fingerprint / passkey login' })
  async passkeyLoginOptions(
    @Request() req: any,
    @Body() dto: PasskeyLoginOptionsDto,
  ): Promise<{ success: boolean; data: PublicKeyCredentialRequestOptionsJSON }> {
    return { success: true, data: await this.webAuthnService.loginOptions(req, dto) };
  }

  @Post('passkeys/login/verify')
  @Public()
  @UseGuards(AuthRateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Complete a fingerprint / passkey login; same response as POST /auth/login' })
  @ApiResponse({ status: 429, description: 'Too many failed attempts; 5-minute cooldown' })
  async passkeyLoginVerify(@Request() req: any, @Body() dto: PasskeyLoginVerifyDto) {
    const session = await this.loginAttempts.run(req, 'fingerprint', dto.credential?.id, () =>
      this.webAuthnService.verifyLogin(req, dto),
    );
    await this.sessions.recordLogin(req, session, 'FINGERPRINT');
    return session;
  }
}
