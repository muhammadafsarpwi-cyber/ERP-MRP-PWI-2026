import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Continuous microphone recorder for the AI Assistant (MediaRecorder only).
 *
 * Recording runs until the user clicks Stop or Cancel. There is no browser
 * SpeechRecognition here: it ends a phrase on every pause, which cut speakers
 * off mid-sentence. The clip is transcribed server-side instead (Gemini via
 * POST /ai/transcribe), which handles mixed Urdu + English and factory terms.
 *
 * On stop, the clip is converted to 16 kHz mono WAV when the browser can
 * decode it: WAV is accepted by every speech engine and stays small
 * (about 32 KB per second).
 */

/** Hard safety limit; the timer shows the user how long they have spoken. */
export const MAX_RECORDING_SECONDS = 300;

const TARGET_SAMPLE_RATE = 16000;

/** Preferred containers, best-first. */
const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return MIME_CANDIDATES.find((t) => MediaRecorder.isTypeSupported(t));
}

export interface RecordedVoicePayload {
  blob: Blob;
  mimeType: string;
  durationSeconds: number;
}

export interface UseVoiceRecorder {
  isRecording: boolean;
  /** Whole seconds elapsed since recording started (0 when idle). */
  elapsedSeconds: number;
  /** True when the safety limit stopped the recording (caller should collect it). */
  reachedLimit: boolean;
  /** Human-readable failure (permission denied, no microphone, unsupported browser). */
  error: string | null;
  start: () => Promise<boolean>;
  /** Stops and resolves the recorded clip (null when nothing was captured). */
  stop: () => Promise<RecordedVoicePayload | null>;
  /** Stops and discards the recording. */
  cancel: () => void;
}

export function useVoiceRecorder(): UseVoiceRecorder {
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [reachedLimit, setReachedLimit] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const mimeTypeRef = useRef<string>('');
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = useRef<number>(0);

  const clearTimer = useCallback(() => {
    if (tickRef.current) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
  }, []);

  /** Stop tracks unconditionally — the microphone indicator must always turn off. */
  const releaseStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const stop = useCallback((): Promise<RecordedVoicePayload | null> => {
    clearTimer();
    const recorder = recorderRef.current;
    const durationSeconds = startedAtRef.current ? (Date.now() - startedAtRef.current) / 1000 : 0;
    return new Promise((resolve) => {
      const finish = async () => {
        const rawMime = (mimeTypeRef.current || recorder?.mimeType || 'audio/webm').split(';')[0].trim();
        const rawBlob = new Blob(chunksRef.current, { type: rawMime });
        chunksRef.current = [];
        recorderRef.current = null;
        releaseStream();
        setIsRecording(false);
        setElapsedSeconds(0);
        if (rawBlob.size === 0) {
          resolve(null);
          return;
        }
        const converted = await toWav16k(rawBlob);
        resolve({ ...(converted ?? { blob: rawBlob, mimeType: rawMime }), durationSeconds });
      };

      if (!recorder || recorder.state === 'inactive') {
        void finish();
        return;
      }
      recorder.onstop = () => void finish();
      try {
        recorder.requestData();
      } catch {}
      try {
        recorder.stop();
      } catch {
        void finish();
      }
    });
  }, [clearTimer, releaseStream]);

  const cancel = useCallback(() => {
    clearTimer();
    const recorder = recorderRef.current;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {}
    }
    recorderRef.current = null;
    chunksRef.current = [];
    releaseStream();
    setIsRecording(false);
    setElapsedSeconds(0);
    setReachedLimit(false);
  }, [clearTimer, releaseStream]);

  const start = useCallback(async (): Promise<boolean> => {
    setError(null);
    setReachedLimit(false);
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setError('Voice recording is not supported in this browser. Please use Chrome, Edge, Firefox or Safari.');
      return false;
    }
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      setError('The microphone only works over HTTPS or on localhost. Open the ERP with a secure address.');
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      streamRef.current = stream;

      const mimeType = pickMimeType();
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32000 });
      } catch {
        recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      }
      mimeTypeRef.current = mimeType || recorder.mimeType || 'audio/webm';
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };
      // If the device disappears mid-recording, keep what was captured.
      stream.getAudioTracks().forEach((track) => {
        track.onended = () => {
          if (recorderRef.current === recorder && recorder.state !== 'inactive') {
            setReachedLimit(true);
            clearTimer();
            try { recorder.stop(); } catch {}
          }
        };
      });

      recorder.start(1000); // a chunk every second, so nothing is lost
      recorderRef.current = recorder;
      startedAtRef.current = Date.now();
      setIsRecording(true);
      setElapsedSeconds(0);
      tickRef.current = setInterval(() => {
        const secs = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setElapsedSeconds(secs);
        if (secs >= MAX_RECORDING_SECONDS) setReachedLimit(true);
      }, 250);
      return true;
    } catch (err: any) {
      releaseStream();
      setIsRecording(false);
      const name = err?.name;
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
        setError(
          'Microphone access was denied. Click the lock icon in the address bar, set Microphone to Allow, then try again.',
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setError('No microphone was found. Connect a microphone and try again.');
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        setError('The microphone is being used by another application. Close it and try again.');
      } else {
        setError('Could not start recording. Please try again.');
      }
      return false;
    }
  }, [clearTimer, releaseStream]);

  // Unmount safety: never leave the microphone open.
  useEffect(() => cancel, [cancel]);

  return { isRecording, elapsedSeconds, reachedLimit, error, start, stop, cancel };
}

/** Decode any recorded container and re-encode it as 16 kHz mono PCM16 WAV. */
async function toWav16k(blob: Blob): Promise<{ blob: Blob; mimeType: string } | null> {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    const OfflineCtx = window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
    if (!AudioCtx || !OfflineCtx) return null;

    const arrayBuffer = await blob.arrayBuffer();
    const decodeCtx = new AudioCtx();
    let decoded: AudioBuffer;
    try {
      decoded = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
    } finally {
      void decodeCtx.close().catch(() => {});
    }
    const duration = Math.min(decoded.duration, MAX_RECORDING_SECONDS);
    const length = Math.max(1, Math.ceil(duration * TARGET_SAMPLE_RATE));
    const offlineCtx = new OfflineCtx(1, length, TARGET_SAMPLE_RATE);
    const source = offlineCtx.createBufferSource();
    source.buffer = decoded;
    source.connect(offlineCtx.destination);
    source.start(0);
    const rendered = await offlineCtx.startRendering();
    return { blob: encodeMonoWav16Bit(rendered.getChannelData(0), TARGET_SAMPLE_RATE), mimeType: 'audio/wav' };
  } catch {
    return null; // send the original container; the server accepts webm/ogg/mp4 too
  }
}

function encodeMonoWav16Bit(samples: Float32Array, sampleRate: number): Blob {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format = 1
  view.setUint16(22, 1, true); // Mono = 1 channel
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // 16 bits per sample
  writeString(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/** Blob → raw base64 (no data: prefix) for the backend's JSON audio contract. */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read the recorded audio.'));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const comma = dataUrl.indexOf(',');
      resolve(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl);
    };
    reader.readAsDataURL(blob);
  });
}
