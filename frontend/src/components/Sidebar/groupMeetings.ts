import type { CurrentMeeting } from './SidebarProvider';

export interface MeetingGroup {
  label: string;
  meetings: CurrentMeeting[];
}

const GROUP_ORDER = ['Today', 'Yesterday', 'Previous 7 days', 'Earlier'] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

function parseDate(value?: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Whole calendar days between `date` and `now` in local time (0 = today). */
function daysAgo(date: Date, now: Date): number {
  return Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
}

/**
 * Groups meetings (already newest first) into Today / Yesterday / Previous 7 days / Earlier.
 * Dates come from `created_at` in the api_get_meetings payload. Without any creation dates
 * everything is one "Meetings" group in the order received.
 */
export function groupMeetings(meetings: CurrentMeeting[], now: Date = new Date()): MeetingGroup[] {
  if (!meetings.some((m) => parseDate(m.createdAt))) {
    return meetings.length ? [{ label: 'Meetings', meetings }] : [];
  }
  const buckets = new Map<string, CurrentMeeting[]>(GROUP_ORDER.map((label) => [label, []]));
  for (const meeting of meetings) {
    const date = parseDate(meeting.createdAt);
    const days = date ? daysAgo(date, now) : Infinity;
    const label = days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days <= 7 ? 'Previous 7 days' : 'Earlier';
    buckets.get(label)!.push(meeting);
  }
  return GROUP_ORDER.map((label) => ({ label, meetings: buckets.get(label)! })).filter((g) => g.meetings.length);
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dateYearFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

/** Short time label for a meeting row: time today/yesterday, weekday this week, else a date. */
export function meetingTimeLabel(createdAt: string | undefined, now: Date = new Date()): string | null {
  const date = parseDate(createdAt);
  if (!date) return null;
  const days = daysAgo(date, now);
  if (days <= 1) return timeFormat.format(date);
  if (days <= 7) return weekdayFormat.format(date);
  return date.getFullYear() === now.getFullYear() ? dateFormat.format(date) : dateYearFormat.format(date);
}

/** Elapsed seconds as m:ss or h:mm:ss. */
export function formatElapsed(totalSeconds: number | null | undefined): string {
  const s = Math.max(0, Math.floor(totalSeconds ?? 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${String(m).padStart(2, '0')}:${sec}`;
}
