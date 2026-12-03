import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { cleanTranscript } from './universal-llm.service';
import { MAX_TRANSCRIBE_AUDIO_BYTES, VoiceTranscriptionService } from './voice-transcription.service';

describe('cleanTranscript', () => {
  it('strips labels, fences, quotes and extra whitespace', () => {
    expect(cleanTranscript('Transcript: "Spoke division ka   SOC status batao."')).toBe('Spoke division ka SOC status batao.');
    expect(cleanTranscript('```\nShow open Purchase Orders.\n```')).toBe('Show open Purchase Orders.');
  });

  it('returns empty text for the no-speech marker', () => {
    expect(cleanTranscript('[no speech]')).toBe('');
    expect(cleanTranscript('  ')).toBe('');
  });

  it('keeps mixed Urdu and English text intact', () => {
    expect(cleanTranscript('آج Plating میں کتنے CTN بنے؟')).toBe('آج Plating میں کتنے CTN بنے؟');
  });
});

describe('VoiceTranscriptionService', () => {
  const audio = Buffer.from('RIFF....WAVEfmt ');

  function build(opts: { gemini?: jest.Mock; whisperEnabled?: boolean; whisper?: jest.Mock }) {
    const llm = { transcribeAudio: opts.gemini ?? jest.fn() } as any;
    const whisper = { enabled: opts.whisperEnabled ?? false, transcribe: opts.whisper ?? jest.fn() } as any;
    return new VoiceTranscriptionService(llm, whisper);
  }

  it('uses Gemini first and passes the language hint and org', async () => {
    const gemini = jest.fn().mockResolvedValue({ text: 'Show GRS stock', model: 'gemini-2.0-flash', providerLabel: 'x' });
    const svc = build({ gemini });
    const result = await svc.transcribe(audio, 'audio/wav', { language: 'ur', orgId: 'org-1' });
    expect(result).toEqual({ text: 'Show GRS stock', engine: 'gemini', model: 'gemini-2.0-flash', language: 'ur' });
    expect(gemini).toHaveBeenCalledWith(audio, 'audio/wav', { languageHint: 'ur', orgId: 'org-1' });
  });

  it('falls back to Whisper when Gemini fails and Whisper is configured', async () => {
    const gemini = jest.fn().mockRejectedValue(new Error('HTTP 500'));
    const whisper = jest.fn().mockResolvedValue({ text: 'breakdown report', language: 'en' });
    const svc = build({ gemini, whisperEnabled: true, whisper });
    const result = await svc.transcribe(audio, 'audio/webm');
    expect(result.engine).toBe('whisper');
    expect(result.text).toBe('breakdown report');
  });

  it('returns a clean 503 without leaking provider errors when nothing can transcribe', async () => {
    const gemini = jest.fn().mockRejectedValue(new Error('Google Gemini transcription error (HTTP 400): secret detail'));
    const svc = build({ gemini });
    await expect(svc.transcribe(audio, 'audio/webm')).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(svc.transcribe(audio, 'audio/webm')).rejects.not.toThrow(/secret detail/);
  });

  it('rejects invalid, empty and oversized payloads', () => {
    const svc = build({});
    expect(() => svc.decode('not base64 !!')).toThrow(BadRequestException);
    expect(() => svc.decode('')).toThrow(BadRequestException);
    const big = Buffer.alloc(MAX_TRANSCRIBE_AUDIO_BYTES + 1).toString('base64');
    expect(() => svc.decode(big)).toThrow(BadRequestException);
    expect(svc.decode(`data:audio/wav;base64,${audio.toString('base64')}`).equals(audio)).toBe(true);
  });
});
