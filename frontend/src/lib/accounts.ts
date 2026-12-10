// Google and Microsoft accounts: types for the native commands (src-tauri/src/accounts) and
// pure helpers for calendar events and for the content sent to Google Docs and Sheets.
import { dayKey } from '@/lib/meeting-organize';

export type Provider = 'google' | 'microsoft';

export const PROVIDER_LABELS: Record<Provider, string> = { google: 'Google', microsoft: 'Microsoft' };

export interface AccountStatus {
  provider: Provider;
  connected: boolean;
  email: string | null;
  /** An app registration is set (entered by the user or built into this copy of Swaraloka). */
  has_client: boolean;
  /** The registration was entered by the user. */
  custom_client: boolean;
  client_id: string | null;
}

export interface CalendarEvent {
  provider: Provider;
  id: string;
  title: string;
  /** RFC 3339, or a date ("2026-12-25") for Google all-day events. */
  start: string;
  /** Exclusive end, in the same form as `start`. */
  end: string;
  all_day: boolean;
  location: string | null;
  url: string | null;
}

export interface CalendarEvents {
  events: CalendarEvent[];
  problems: { provider: Provider; message: string }[];
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A local Date for an event time: date-only values are local midnight. */
export function eventTime(value: string): Date {
  const date = value.match(DATE_ONLY);
  return date ? new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3])) : new Date(value);
}

/** Days are capped so a malformed event can't fill the whole calendar. */
const MAX_EVENT_DAYS = 31;

/**
 * Events by local day. Timed events show on the day they start; all-day events on every
 * day they cover. Each day lists all-day events first, then by start time.
 */
export function eventsByDay(events: CalendarEvent[]): Map<string, CalendarEvent[]> {
  const days = new Map<string, CalendarEvent[]>();
  const add = (key: string, event: CalendarEvent) => days.set(key, [...(days.get(key) ?? []), event]);
  const sorted = [...events].sort(
    (a, b) => Number(b.all_day) - Number(a.all_day) || eventTime(a.start).getTime() - eventTime(b.start).getTime(),
  );
  for (const event of sorted) {
    const start = eventTime(event.start);
    if (Number.isNaN(start.getTime())) continue;
    if (!event.all_day) {
      add(dayKey(start), event);
      continue;
    }
    const end = eventTime(event.end);
    let day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    for (let i = 0; i < MAX_EVENT_DAYS && (i === 0 || day < end); i++) {
      add(dayKey(day), event);
      day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
    }
  }
  return days;
}

/**
 * The timed event going on at `now`, or starting within `earlyMinutes`. When several match,
 * the one that starts closest to `now`.
 */
export function currentEvent(events: CalendarEvent[], now = new Date(), earlyMinutes = 10): CalendarEvent | null {
  const t = now.getTime();
  const candidates = events.filter((e) => {
    if (e.all_day || !e.title.trim()) return false;
    const start = eventTime(e.start).getTime();
    const end = eventTime(e.end).getTime();
    return start - earlyMinutes * 60_000 <= t && t < end;
  });
  candidates.sort((a, b) => Math.abs(eventTime(a.start).getTime() - t) - Math.abs(eventTime(b.start).getTime() - t));
  return candidates[0] ?? null;
}

// ---------------------------------------------------------------------------------------------
// What gets sent

export interface TranscriptLine {
  text: string;
  /** Seconds from the start of the recording. */
  audio_start_time?: number | null;
  timestamp?: string;
}

/** [MM:SS] or [H:MM:SS] from seconds. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${m}:${sec}` : `${m}:${sec}`;
}

function lineTime(line: TranscriptLine): string {
  return typeof line.audio_start_time === 'number' ? clock(line.audio_start_time) : '';
}

/** Backslash-escapes characters Markdown would read as formatting. */
export function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_{}[\]()#+\-.!|<>~])/g, '\\$1');
}

export interface MeetingContent {
  title: string;
  /** Shown under the title, for example "9 Dec 2026, 10:00". */
  dateLabel?: string;
  summaryMarkdown?: string;
  transcript?: TranscriptLine[];
}

/** One Markdown text: title, date, summary, then the transcript. */
export function meetingMarkdown({ title, dateLabel, summaryMarkdown, transcript }: MeetingContent): string {
  const parts = [`# ${escapeMarkdown(title.trim() || 'Untitled')}`];
  if (dateLabel) parts.push(escapeMarkdown(dateLabel));
  if (summaryMarkdown?.trim()) parts.push('## Summary', summaryMarkdown.trim());
  if (transcript?.length) {
    parts.push(
      '## Transcript',
      transcript
        .filter((line) => line.text.trim())
        .map((line) => {
          const time = lineTime(line);
          return `${time ? `**${time}** ` : ''}${escapeMarkdown(line.text.trim())}`;
        })
        .join('  \n'),
    );
  }
  return parts.join('\n\n') + '\n';
}

/** Rows for a Google Sheet: a header, then one row per transcript line. */
export function transcriptRows(transcript: TranscriptLine[]): string[][] {
  return [
    ['Time', 'Text'],
    ...transcript.filter((line) => line.text.trim()).map((line) => [lineTime(line), line.text.trim()]),
  ];
}

/**
 * HTML for Google Docs, rendered by the same Markdown renderer as the app. Raw HTML in the
 * Markdown is shown as text, never passed through. Images are left out so that Google, when it
 * converts the document, never fetches an address that came from a summary.
 */
export async function markdownToHtml(markdown: string): Promise<string> {
  const [{ createElement }, { renderToStaticMarkup }, { default: ReactMarkdown }, { default: remarkGfm }] =
    await Promise.all([import('react'), import('react-dom/server'), import('react-markdown'), import('remark-gfm')]);
  const body = renderToStaticMarkup(
    createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], disallowedElements: ['img'] }, markdown),
  );
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`;
}

// ---------------------------------------------------------------------------------------------
// Naming recordings after the calendar

const TITLE_FROM_CALENDAR_KEY = 'swaraloka.titleFromCalendar';

/** Whether new recordings take the name of the event going on (on unless turned off). */
export function getTitleFromCalendar(): boolean {
  try {
    return localStorage.getItem(TITLE_FROM_CALENDAR_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setTitleFromCalendar(on: boolean): void {
  try {
    localStorage.setItem(TITLE_FROM_CALENDAR_KEY, on ? 'on' : 'off');
  } catch {
    // Private storage unavailable: the default stays.
  }
}

/**
 * The title of the event going on now in a connected calendar, or null. Gives up after
 * `timeoutMs` so starting a recording is never held up by a slow network.
 */
export async function calendarTitleForNow(
  fetchEvents: (start: string, end: string) => Promise<CalendarEvents>,
  now = new Date(),
  timeoutMs = 2500,
): Promise<string | null> {
  if (!getTitleFromCalendar()) return null;
  const start = new Date(now.getTime() - 12 * 3600_000).toISOString();
  const end = new Date(now.getTime() + 3600_000).toISOString();
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs));
  try {
    const result = await Promise.race([fetchEvents(start, end), timeout]);
    return result ? (currentEvent(result.events, now)?.title.trim() ?? null) : null;
  } catch {
    return null;
  }
}
