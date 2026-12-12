import { useUserStore } from '../../store/userStore';

/**
 * Per-user "read" and "cleared" state for header items that have no read flag of
 * their own: the company email log and the live nipple import alerts. Both are
 * shared or calculated, so clearing them hides them for this user in this
 * browser and never deletes company data.
 */
export interface EmailInboxState {
  /** Deliveries last updated at or before this time are read. */
  readAt?: string;
  /** Deliveries last updated at or before this time are hidden. */
  clearedAt?: string;
  /** Failed deliveries opened one by one after `readAt`. */
  readIds: string[];
}

export interface AlertInboxState {
  /** Alerts are read / cleared for one day only and come back while still due. */
  day: string;
  readCodes: string[];
  clearedCodes: string[];
}

const storageKey = (scope: string) => `pwi_header_${scope}_${useUserStore.getState().user?.id || 'anon'}`;

function read<T>(scope: string): Partial<T> {
  try {
    return JSON.parse(localStorage.getItem(storageKey(scope)) || '{}') || {};
  } catch {
    return {};
  }
}

function write(scope: string, value: unknown): void {
  try {
    localStorage.setItem(storageKey(scope), JSON.stringify(value));
  } catch {
    /* storage is full or blocked: the state simply lasts until reload */
  }
}

/** Calendar day in Pakistan (YYYY-MM-DD). */
const todayPkt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());

export const getEmailInboxState = (): EmailInboxState => ({ readIds: [], ...read<EmailInboxState>('email') });
export const saveEmailInboxState = (state: EmailInboxState): void => write('email', state);

export function getAlertInboxState(): AlertInboxState {
  const empty: AlertInboxState = { day: todayPkt(), readCodes: [], clearedCodes: [] };
  const saved = read<AlertInboxState>('alerts');
  return saved.day === empty.day ? { ...empty, ...saved } : empty;
}
export const saveAlertInboxState = (state: AlertInboxState): void => write('alerts', state);

/** Tells the bell and the Notifications page to reload after either one changes the list. */
export const NOTIFICATIONS_CHANGED_EVENT = 'pwi:notifications-changed';
