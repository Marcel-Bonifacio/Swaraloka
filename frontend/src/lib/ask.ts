// Ask: questions about past meetings, answered on this computer (src-tauri/src/ask).
import { invoke } from '@tauri-apps/api/core';

export interface AskSource {
  /** The number the answer cites it by, like [2]. */
  number: number;
  cited: boolean;
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  kind: 'transcript' | 'summary';
  /** Seconds from the start of the recording, for transcript passages that have it. */
  atSeconds: number | null;
  text: string;
}

export interface AskResult {
  /** Empty when no meeting matched the question. */
  answer: string;
  sources: AskSource[];
}

export interface AskExchange {
  question: string;
  result: AskResult;
}

export const MAX_QUESTION_LENGTH = 500;

export function askMeetings(question: string): Promise<AskResult> {
  return invoke<AskResult>('api_ask_meetings', { question });
}

export function cancelAsk(): Promise<void> {
  return invoke<void>('api_ask_cancel');
}

/** The sources to show: the ones the answer cites, or all of them when it cites none. */
export function shownSources(sources: AskSource[]): AskSource[] {
  const cited = sources.filter((source) => source.cited);
  return cited.length > 0 ? cited : sources;
}

/** "12:05" or "1:02:05". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** Where a passage comes from, for example "1 Dec 2026 · 12:05" or "1 Dec 2026 · Summary". */
export function sourcePlace(source: AskSource, locale?: string): string {
  const date = new Date(source.meetingDate);
  const day = Number.isNaN(date.getTime())
    ? source.meetingDate.slice(0, 10)
    : date.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  if (source.kind === 'summary') return `${day} · Summary`;
  return source.atSeconds == null ? day : `${day} · ${clock(source.atSeconds)}`;
}

const STORAGE_KEY = 'swaraloka.ask.last';

/** The last question and answer, kept for this window so going to a meeting and back keeps them. */
export function loadLastExchange(
  storage: Pick<Storage, 'getItem'> | undefined = globalThis.sessionStorage,
): AskExchange | null {
  try {
    const value = JSON.parse(storage?.getItem(STORAGE_KEY) ?? 'null');
    if (typeof value?.question !== 'string' || typeof value?.result?.answer !== 'string') return null;
    if (!Array.isArray(value.result.sources)) return null;
    return value as AskExchange;
  } catch {
    return null;
  }
}

export function saveLastExchange(
  exchange: AskExchange | null,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = globalThis.sessionStorage,
): void {
  try {
    if (exchange) storage?.setItem(STORAGE_KEY, JSON.stringify(exchange));
    else storage?.removeItem(STORAGE_KEY);
  } catch {
    // Storage full or unavailable: the answer just isn't kept.
  }
}
