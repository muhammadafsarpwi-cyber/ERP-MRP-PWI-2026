import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Live voice typing with the browser's own speech engine (Web Speech API).
 *
 * Words are delivered while the user speaks. Browsers end a recognition session
 * after a pause, so sessions are chained until the user clicks Stop: text from
 * finished sessions is kept, and a pause never cuts the speaker off.
 *
 * Do not open getUserMedia / MediaRecorder at the same time: on some Windows
 * drivers the microphone is exclusive and recognition then hears silence.
 */

export type LiveSpeechLanguage = 'ur-PK' | 'en-US';

/** Tried in order when the engine reports the language as unsupported. */
const LANGUAGE_CHAIN: Record<LiveSpeechLanguage, string[]> = {
  'ur-PK': ['ur-PK', 'ur', 'ur-IN'],
  'en-US': ['en-US', 'en-PK', 'en-GB'],
};

export const MAX_LISTENING_SECONDS = 300;
const RESTART_DELAY_MS = 120;
/** Sessions that end at once, back to back, mean the engine is not really running. */
const MAX_INSTANT_ENDS = 6;
/** How long Stop waits for the engine to finalise the last words. */
const STOP_GRACE_MS = 1500;

interface SpeechResultLike {
  isFinal: boolean;
  0: { transcript: string };
}

interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: { results: ArrayLike<SpeechResultLike> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

function recognitionConstructor(): (new () => RecognitionLike) | undefined {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as Record<string, (new () => RecognitionLike) | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export const isLiveSpeechSupported = (): boolean => Boolean(recognitionConstructor());

/** Join two pieces of dictated text with a single space. */
export const joinSpeech = (before: string, after: string): string =>
  [before.trim(), after.trim()].filter(Boolean).join(' ');

const PERMISSION_MESSAGE =
  'Microphone access is blocked. Click the lock icon in the address bar, set Microphone to Allow, then click the mic again.';

const ERROR_MESSAGES: Record<string, string> = {
  'not-allowed': PERMISSION_MESSAGE,
  'service-not-allowed':
    'This browser has speech recognition turned off. Allow it in the browser settings, or open the ERP in Chrome or Edge.',
  'audio-capture': 'No microphone was found. Connect a microphone, then click the mic again.',
  network: 'Live voice typing needs an internet connection. Check the connection, then click the mic again.',
  'language-not-supported': 'This browser cannot recognise the selected voice language. Switch the language or use Chrome.',
};

const STOPPED_MESSAGE = 'The browser stopped listening. Click the mic to continue, or type your question.';

export interface UseLiveSpeech {
  isListening: boolean;
  /** The engine is running; false while the browser is still asking for the microphone. */
  isReady: boolean;
  elapsedSeconds: number;
  /** `onText` receives everything heard so far, including words still being recognised. */
  start: (language: LiveSpeechLanguage, onText: (text: string) => void, onError: (message: string) => void) => void;
  /** Resolves with the final text once the engine has settled. */
  stop: () => Promise<string>;
  /** Stop at once and ignore anything still being recognised. */
  cancel: () => void;
}

export function useLiveSpeech(): UseLiveSpeech {
  const [isListening, setIsListening] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const recognitionRef = useRef<RecognitionLike | null>(null);
  /** The user still wants to dictate; false once Stop, Cancel or a fatal error happens. */
  const wantedRef = useRef(false);
  const committedRef = useRef('');
  const sessionRef = useRef('');
  const restartRef = useRef<number>();
  const tickRef = useRef<number>();
  const graceRef = useRef<number>();
  const settleRef = useRef<((text: string) => void) | null>(null);
  const stoppingRef = useRef<Promise<string> | null>(null);

  const heard = () => joinSpeech(committedRef.current, sessionRef.current);

  /** Detach the engine, reset the UI and hand the text to a pending Stop. */
  const finish = useCallback(() => {
    wantedRef.current = false;
    window.clearTimeout(restartRef.current);
    window.clearTimeout(graceRef.current);
    window.clearInterval(tickRef.current);
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      recognition.onstart = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.abort();
      } catch {
        // Already ended.
      }
    }
    setIsListening(false);
    setIsReady(false);
    setElapsedSeconds(0);
    stoppingRef.current = null;
    const settle = settleRef.current;
    settleRef.current = null;
    settle?.(heard());
  }, []);

  const stop = useCallback((): Promise<string> => {
    if (stoppingRef.current) return stoppingRef.current;
    wantedRef.current = false;
    const pending = new Promise<string>((resolve) => {
      settleRef.current = resolve;
    });
    stoppingRef.current = pending;
    const recognition = recognitionRef.current;
    if (!recognition) {
      finish();
      return pending;
    }
    graceRef.current = window.setTimeout(finish, STOP_GRACE_MS);
    try {
      recognition.stop(); // onend → finish, after the last words are final
    } catch {
      finish();
    }
    return pending;
  }, [finish]);

  const start = useCallback(
    (language: LiveSpeechLanguage, onText: (text: string) => void, onError: (message: string) => void) => {
      const Recognition = recognitionConstructor();
      if (!Recognition || wantedRef.current || recognitionRef.current) return;
      if (window.isSecureContext === false) {
        onError('The microphone only works over HTTPS or on localhost. Open the ERP with a secure address.');
        return;
      }

      // Android repeats earlier phrases in continuous mode; chained single phrases are exact.
      const continuous = !/android/i.test(navigator.userAgent);
      let languageIndex = 0;
      let instantEnds = 0;
      let startedAt = 0;

      const fail = (message: string) => {
        finish();
        onError(message);
      };

      const listen = () => {
        const recognition = new Recognition();
        recognitionRef.current = recognition;
        recognition.lang = LANGUAGE_CHAIN[language][languageIndex];
        recognition.continuous = continuous;
        recognition.interimResults = true;
        recognition.maxAlternatives = 1;
        const openedAt = Date.now();

        recognition.onstart = () => {
          setIsReady(true);
          if (startedAt) return;
          // The clock starts when the microphone opens, not while permission is pending.
          startedAt = Date.now();
          tickRef.current = window.setInterval(() => {
            const seconds = Math.floor((Date.now() - startedAt) / 1000);
            setElapsedSeconds(seconds);
            if (seconds >= MAX_LISTENING_SECONDS && wantedRef.current) {
              void stop().then(() => onError('Voice typing stopped after 5 minutes. Click the mic to continue.'));
            }
          }, 250);
        };

        recognition.onresult = (event) => {
          instantEnds = 0;
          sessionRef.current = Array.from(event.results).reduce(
            (text, result) => joinSpeech(text, result[0]?.transcript ?? ''),
            '',
          );
          onText(heard());
        };

        recognition.onerror = ({ error }) => {
          if (error === 'no-speech' || error === 'aborted') return; // a pause: onend restarts
          if (error === 'language-not-supported' && languageIndex < LANGUAGE_CHAIN[language].length - 1) {
            languageIndex += 1;
            return;
          }
          fail(ERROR_MESSAGES[error] ?? STOPPED_MESSAGE);
        };

        recognition.onend = () => {
          // Keep words the engine heard but never marked final.
          committedRef.current = heard();
          sessionRef.current = '';
          if (!wantedRef.current) {
            finish();
            return;
          }
          instantEnds = Date.now() - openedAt < 500 ? instantEnds + 1 : 0;
          if (instantEnds >= MAX_INSTANT_ENDS) {
            fail(STOPPED_MESSAGE);
            return;
          }
          recognitionRef.current = null;
          restartRef.current = window.setTimeout(listen, RESTART_DELAY_MS);
        };

        try {
          recognition.start();
        } catch {
          fail(STOPPED_MESSAGE);
        }
      };

      committedRef.current = '';
      sessionRef.current = '';
      wantedRef.current = true;
      setElapsedSeconds(0);
      setIsReady(false);
      setIsListening(true);
      listen();
    },
    [finish, stop],
  );

  const cancel = useCallback(() => {
    settleRef.current = null; // a Stop still in progress must not deliver discarded text
    finish();
  }, [finish]);

  // Leaving the page must always release the microphone.
  useEffect(() => finish, [finish]);

  return { isListening, isReady, elapsedSeconds, start, stop, cancel };
}
