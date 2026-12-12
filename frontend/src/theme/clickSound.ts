import { create } from 'zustand';

/**
 * Optional UI click tick, synthesised with Web Audio (no audio files).
 * Independent of the background-music player: it never starts, stops or
 * changes music. The preference is stored per browser.
 */
const STORAGE_KEY = 'erp_ui_click_sound';
const PEAK_GAIN = 0.035;
const TICK_SECONDS = 0.035;

const CLICK_TARGETS = '.ant-btn-primary, .erp-workspace-tab, .ant-tabs-tab';
const SILENT_TARGETS = '.erp-tab-close-btn, .ant-btn-loading, .ant-tabs-tab-disabled';

const readEnabled = (): boolean => {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
};

let audioContext: AudioContext | null = null;

/** Must run inside a user gesture: browsers block audio that starts without one. */
export const playClickTick = (): void => {
  try {
    if (typeof window.AudioContext !== 'function') return;
    audioContext = audioContext ?? new window.AudioContext();
    const ctx = audioContext;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);

    const now = ctx.currentTime;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(1700, now);
    oscillator.frequency.exponentialRampToValueAtTime(850, now + TICK_SECONDS);
    gain.gain.setValueAtTime(PEAK_GAIN, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + TICK_SECONDS);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(now);
    oscillator.stop(now + TICK_SECONDS);
  } catch {
    /* Sound is decorative: a blocked or missing audio device must never break a click. */
  }
};

interface ClickSoundState {
  enabled: boolean;
  toggle: () => void;
}

export const useClickSoundStore = create<ClickSoundState>((set, get) => ({
  enabled: readEnabled(),
  toggle: () => {
    const enabled = !get().enabled;
    try {
      window.localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
    } catch {
      /* storage unavailable: the choice lasts for this session */
    }
    set({ enabled });
    if (enabled) playClickTick();
  },
}));

/** One delegated listener for the whole app, portals included. Returns a cleanup. */
export const installClickSound = (): (() => void) => {
  const onClick = (event: MouseEvent) => {
    if (!event.isTrusted || !useClickSoundStore.getState().enabled) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest(CLICK_TARGETS) || target.closest(SILENT_TARGETS)) return;
    playClickTick();
  };
  // Capture phase, so handlers that stop propagation do not mute the tick.
  document.addEventListener('click', onClick, true);
  return () => document.removeEventListener('click', onClick, true);
};
