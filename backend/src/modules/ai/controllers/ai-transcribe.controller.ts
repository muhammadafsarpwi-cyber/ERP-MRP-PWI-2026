import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { TranscribeAudioDto } from '../dto/ai-assistant.dto';
import { AiAccessService } from '../services/ai-access.service';
import { VoiceTranscriptionService } from '../services/voice-transcription.service';

/**
 * POST /ai/transcribe — speech-to-text only (no SQL is run).
 *
 * The AI Assistant records continuously with MediaRecorder, sends the clip
 * here, and puts the returned text into the chat input for the user to review
 * before sending. Transcribed by the organisation's Gemini provider (Urdu +
 * English + factory terms), with Whisper as a fallback when configured.
 */
@ApiTags('ai')
@Controller('ai')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard)
@ApiBearerAuth()
export class AiTranscribeController {
  constructor(
    private readonly transcription: VoiceTranscriptionService,
    private readonly accessService: AiAccessService,
  ) {}

  @Post('transcribe')
  @UseGuards(PermissionGuard)
  @RequirePermission('ai.voice', 'ai.query')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Transcribe a voice recording (Urdu / English / mixed) to text for review' })
  async transcribe(@Body() dto: TranscribeAudioDto, @Req() req: any) {
    const access = await this.accessService.resolve(req);
    const audio = this.transcription.decode(dto.audioBase64);
    const result = await this.transcription.transcribe(audio, dto.mimeType, {
      language: dto.language,
      orgId: access.companyId,
    });
    return { success: true, data: result };
  }
}
