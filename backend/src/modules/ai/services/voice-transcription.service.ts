import { BadRequestException, HttpException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { UniversalLlmService } from './universal-llm.service';
import { WhisperSttService } from './whisper-stt.service';

/** Gemini accepts inline audio up to ~20 MB per request (base64 included). */
export const MAX_TRANSCRIBE_AUDIO_BYTES = 14 * 1024 * 1024;

export interface VoiceTranscript {
  text: string;
  language?: string;
  engine: 'gemini' | 'whisper';
  model?: string;
}

/**
 * Speech-to-text for the AI assistant.
 *
 * Gemini's multimodal audio understanding is the primary engine: it handles
 * code-switched Urdu + English and factory vocabulary (SOC, Spoke, GRS, CTN,
 * Plating, Breakdown …) in one pass. Whisper is used only when no Gemini
 * provider is available or Gemini fails, and it is configured.
 */
@Injectable()
export class VoiceTranscriptionService {
  private readonly logger = new Logger(VoiceTranscriptionService.name);

  constructor(
    private readonly llm: UniversalLlmService,
    private readonly whisper: WhisperSttService,
  ) {}

  /** Decode a base64 (optionally data-URL) payload and enforce size limits. */
  decode(audioBase64: string): Buffer {
    const normalized = audioBase64.startsWith('data:')
      ? audioBase64.slice(audioBase64.indexOf(',') + 1)
      : audioBase64;

    if (!/^[A-Za-z0-9+/=\s]+$/.test(normalized)) {
      throw new BadRequestException({
        success: false,
        error: { code: 'AI_INVALID_AUDIO', message: 'The recording could not be read (invalid base64).' },
      });
    }
    const buffer = Buffer.from(normalized, 'base64');
    if (buffer.length === 0) {
      throw new BadRequestException({
        success: false,
        error: { code: 'AI_EMPTY_AUDIO', message: 'The recording is empty. Please record again.' },
      });
    }
    if (buffer.length > MAX_TRANSCRIBE_AUDIO_BYTES) {
      throw new BadRequestException({
        success: false,
        error: { code: 'AI_AUDIO_TOO_LARGE', message: 'The recording is too long. Please keep it under 5 minutes.' },
      });
    }
    return buffer;
  }

  async transcribe(
    audio: Buffer,
    mimeType: string | undefined,
    opts: { language?: string; orgId?: string } = {},
  ): Promise<VoiceTranscript> {
    const mime = mimeType || 'audio/webm';
    let geminiError: unknown;
    try {
      const result = await this.llm.transcribeAudio(audio, mime, { languageHint: opts.language, orgId: opts.orgId });
      return { text: result.text, engine: 'gemini', model: result.model, language: opts.language };
    } catch (err) {
      geminiError = err;
      this.logger.warn(`Gemini transcription failed: ${(err as Error)?.message ?? err}`);
    }

    if (this.whisper.enabled) {
      const result = await this.whisper.transcribe(audio, { mimeType: mime, language: opts.language });
      return { text: result.text, language: result.language, engine: 'whisper', model: 'whisper-1' };
    }

    if (geminiError instanceof HttpException) throw geminiError;
    throw new ServiceUnavailableException({
      success: false,
      error: {
        code: 'AI_STT_FAILED',
        message: 'Voice transcription is unavailable right now. Please type your question or try again.',
      },
    });
  }
}
