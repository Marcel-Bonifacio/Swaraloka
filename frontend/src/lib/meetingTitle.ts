import { useSyncExternalStore } from 'react';

/* ------------------------------------------------------------------------------------------------
 * Meeting titles for new recordings.
 *
 * Draft title: the optional "Meeting title" field on Home. It lives here (not in page state) so
 * every start path (record button, sidebar "New recording", tray) uses the same value.
 *
 * Backend name: the native side builds the meeting folder from the name plus a minute-resolution
 * timestamp and writes fixed file names into it. A typed title therefore gets a seconds suffix
 * before it is sent, so two recordings with the same title in the same minute do not share a
 * folder. Without a typed title the backend gets `Meeting DD_MM_YY_HH_MM_SS` and the UI shows a
 * friendly local date ("Meeting 8 Dec 2026, 21:47"). Either way the display title is remembered
 * (per window session) and used for display and for the saved meeting.
 * ----------------------------------------------------------------------------------------------*/

let draft = '';
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getDraftMeetingTitle(): string {
  return draft;
}

export function setDraftMeetingTitle(value: string): void {
  if (value === draft) return;
  draft = value;
  listeners.forEach((listener) => listener());
}

/** The Home draft title as React state. */
export function useDraftMeetingTitle(): [string, (value: string) => void] {
  const value = useSyncExternalStore(subscribe, getDraftMeetingTitle, getDraftMeetingTitle);
  return [value, setDraftMeetingTitle];
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Backend name used when the user typed no title: `Meeting DD_MM_YY_HH_MM_SS`. It is safe for a
 * folder name and unique per second; the UI shows friendlyMeetingTitle instead.
 */
export function generateMeetingTitle(now: Date = new Date()): string {
  const year = String(now.getFullYear()).slice(-2);
  return `Meeting ${pad(now.getDate())}_${pad(now.getMonth() + 1)}_${year}_${pad(now.getHours())}_${pad(now.getMinutes())}_${pad(now.getSeconds())}`;
}

/**
 * Title shown and saved when the user typed none, in the user's locale without seconds,
 * for example "Meeting 8 Dec 2026, 21:47". `locale` is for tests; the default is the system locale.
 */
export function friendlyMeetingTitle(now: Date = new Date(), locale?: string): string {
  // Date and time are formatted apart so newer ICU data does not join them with " at ".
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' }).format(now);
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(now);
  return `Meeting ${date}, ${time}`;
}

export interface MeetingTitles {
  /** Shown in the UI and saved as the meeting title. */
  displayTitle: string;
  /** Sent to the native recorder as meetingName (unique per second). */
  backendName: string;
  /** True when the title came from the user. */
  typed: boolean;
}

/**
 * Most file systems allow 255 bytes per folder name. The native side appends
 * `_YYYY-MM-DD_HH-MM` (17 bytes) to the name, and the backend name adds `_HH_MM_SS` (9 bytes),
 * so the typed part sent to the recorder is capped well below that. The full title is still
 * shown and saved.
 */
export const MAX_BACKEND_TITLE_BYTES = 150;

/** `value` cut to at most `maxBytes` UTF-8 bytes without splitting a character. */
export function truncateUtf8(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).length <= maxBytes) return value;
  let out = '';
  let used = 0;
  for (const char of value) {
    const size = encoder.encode(char).length;
    if (used + size > maxBytes) break;
    out += char;
    used += size;
  }
  return out.trimEnd();
}

/** Titles for a recording that starts now. `typedTitle` falls back to the Home draft. */
export function resolveMeetingTitles(typedTitle?: string, now: Date = new Date()): MeetingTitles {
  const typed = (typedTitle ?? getDraftMeetingTitle()).trim();
  if (!typed) {
    return { displayTitle: friendlyMeetingTitle(now), backendName: generateMeetingTitle(now), typed: false };
  }
  return {
    displayTitle: typed,
    backendName: `${truncateUtf8(typed, MAX_BACKEND_TITLE_BYTES)}_${pad(now.getHours())}_${pad(now.getMinutes())}_${pad(now.getSeconds())}`,
    typed: true,
  };
}

const DISPLAY_TITLE_KEY = 'recording_display_title';

/**
 * Remember the plain title for a backend name (cleared by forgetDisplayTitle). It is stored
 * before the native start so the recording-started listener can read it. Returns an undo for a
 * start that fails: it puts back the previous entry, but only while this entry is still the
 * stored one, so a start that lost a race never removes the live recording's title.
 */
export function rememberDisplayTitle(backendName: string, displayTitle: string): () => void {
  const value = JSON.stringify({ backendName, displayTitle });
  let previous: string | null;
  try {
    previous = sessionStorage.getItem(DISPLAY_TITLE_KEY);
    sessionStorage.setItem(DISPLAY_TITLE_KEY, value);
  } catch {
    // sessionStorage unavailable: the backend name is used as the title.
    return () => {};
  }
  return () => {
    try {
      if (sessionStorage.getItem(DISPLAY_TITLE_KEY) !== value) return;
      if (previous === null) sessionStorage.removeItem(DISPLAY_TITLE_KEY);
      else sessionStorage.setItem(DISPLAY_TITLE_KEY, previous);
    } catch {
      // ignore
    }
  };
}

export function forgetDisplayTitle(): void {
  try {
    sessionStorage.removeItem(DISPLAY_TITLE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Replace the plain title of the recording named `backendName`, if it is still the remembered one
 * (a later recording may have started meanwhile). Returns whether it was replaced.
 */
export function retitleIfCurrent(backendName: string, displayTitle: string): boolean {
  try {
    const raw = sessionStorage.getItem(DISPLAY_TITLE_KEY);
    const stored = raw ? (JSON.parse(raw) as { backendName?: unknown }) : null;
    if (stored?.backendName !== backendName) return false;
    sessionStorage.setItem(DISPLAY_TITLE_KEY, JSON.stringify({ backendName, displayTitle }));
    return true;
  } catch {
    return false;
  }
}

/** The plain title for a backend meeting name, or the name itself when none was remembered. */
export function displayTitleFor(backendName: string): string;
export function displayTitleFor(backendName: string | null | undefined): string | null;
export function displayTitleFor(backendName: string | null | undefined): string | null {
  if (!backendName) return backendName ?? null;
  try {
    const raw = sessionStorage.getItem(DISPLAY_TITLE_KEY);
    if (raw) {
      const stored = JSON.parse(raw) as { backendName?: unknown; displayTitle?: unknown };
      if (stored.backendName === backendName && typeof stored.displayTitle === 'string' && stored.displayTitle) {
        return stored.displayTitle;
      }
    }
  } catch {
    // ignore malformed or unavailable storage
  }
  return backendName;
}
