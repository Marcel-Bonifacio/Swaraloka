import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { clsx } from 'clsx';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useRouter, useSearchParams } from '@/lib/navigation';
import { useSidebar, type CurrentMeeting } from '@/components/Sidebar/SidebarProvider';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import {
  PROVIDER_LABELS,
  eventTime,
  eventsByDay,
  type AccountStatus,
  type CalendarEvent,
  type CalendarEvents,
} from '@/lib/accounts';
import { dayKey, folderPath, formatLength, localeWeekStart, meetingsByDay, monthGrid } from '@/lib/meeting-organize';

const MAX_IN_CELL = 3;

/**
 * Events from connected Google and Outlook calendars for the days shown. Nothing is asked for
 * when no account is connected.
 */
function useCalendarEvents(first: Date, last: Date) {
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const from = first.toISOString();
  const to = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1).toISOString();
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const accounts = await invoke<AccountStatus[]>('api_accounts_status');
        if (!accounts.some((a) => a.connected)) {
          if (!cancelled) {
            setEvents([]);
            setProblems([]);
          }
          return;
        }
        const result = await invoke<CalendarEvents>('api_calendar_events', { start: from, end: to });
        if (cancelled) return;
        setEvents(result.events);
        setProblems(result.problems.map((p) => `${PROVIDER_LABELS[p.provider]}: ${p.message}`));
      } catch (error) {
        if (!cancelled) setProblems([typeof error === 'string' ? error : "Couldn't load calendar events."]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [from, to]);
  return { events, problems };
}

function eventMeta(event: CalendarEvent): string {
  const when = event.all_day
    ? 'All day'
    : `${timeFormat.format(eventTime(event.start))} – ${timeFormat.format(eventTime(event.end))}`;
  return [when, event.location].filter(Boolean).join(' · ');
}

const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const dayTitleFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const dayLabelFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

/** The day in `?day=YYYY-MM-DD`, or today. */
function parseDay(value: string | null): Date {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (!Number.isNaN(date.getTime())) return date;
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Same day of the month `months` away, clamped to that month's last day. */
function addMonths(date: Date, months: number): Date {
  const last = new Date(date.getFullYear(), date.getMonth() + months + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() + months, Math.min(date.getDate(), last));
}

export default function CalendarPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { meetings, folders, setCurrentMeeting } = useSidebar();
  const selected = parseDay(searchParams.get('day'));
  const selectedKey = dayKey(selected);
  const todayKey = dayKey(new Date());
  const weekStart = useMemo(() => localeWeekStart(), []);
  const weeks = useMemo(
    () => monthGrid(selected.getFullYear(), selected.getMonth(), weekStart),
    [selected.getFullYear(), selected.getMonth(), weekStart], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const byDay = useMemo(() => meetingsByDay(meetings), [meetings]);
  const dayMeetings = byDay.get(selectedKey) ?? [];
  const lastWeek = weeks[weeks.length - 1];
  const { events, problems } = useCalendarEvents(weeks[0][0].date, lastWeek[lastWeek.length - 1].date);
  const eventDays = useMemo(() => eventsByDay(events), [events]);
  const dayEvents = eventDays.get(selectedKey) ?? [];
  const gridRef = useRef<HTMLDivElement>(null);
  const focusAfterMove = useRef(false);

  const select = (date: Date, focus = false) => {
    focusAfterMove.current = focus;
    router.replace(`/calendar?day=${dayKey(date)}`);
  };

  // Keep keyboard focus on the selected day after arrow keys change it.
  useEffect(() => {
    if (!focusAfterMove.current) return;
    focusAfterMove.current = false;
    gridRef.current?.querySelector<HTMLElement>(`[data-day="${selectedKey}"]`)?.focus();
  }, [selectedKey]);

  const openMeeting = (meeting: CurrentMeeting) => {
    setCurrentMeeting({ id: meeting.id, title: meeting.title });
    router.push(`/meeting-details?id=${meeting.id}`);
  };

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (event.key in step) {
      event.preventDefault();
      select(addDays(selected, step[event.key]), true);
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      select(addMonths(selected, event.key === 'PageUp' ? -1 : 1), true);
    }
  };

  return (
    // Narrow windows put the day's meetings under the month; wide ones beside it.
    <div className="flex h-full min-h-0 flex-1 flex-col bg-bg lg:flex-row">
      <section aria-label="Calendar" className="flex min-h-0 min-w-0 flex-1 flex-col px-6 pb-4 pt-5 lg:pb-6">
        <header className="flex shrink-0 items-center justify-between gap-4 pb-4">
          <h1 className="text-heading text-ink" aria-live="polite">
            {monthFormat.format(selected)}
          </h1>
          <div className="flex items-center gap-1">
            <IconButton label="Previous month" onClick={() => select(addMonths(selected, -1))}>
              <ChevronLeft aria-hidden="true" />
            </IconButton>
            <Button variant="secondary" size="sm" onClick={() => select(new Date())}>
              Today
            </Button>
            <IconButton label="Next month" onClick={() => select(addMonths(selected, 1))}>
              <ChevronRight aria-hidden="true" />
            </IconButton>
          </div>
        </header>

        {/* Each day button names its full date, so the weekday row is visual only. */}
        <div aria-hidden="true" className="grid shrink-0 grid-cols-7 border-b border-border pb-1.5">
          {weeks[0].map((day) => (
            <div key={day.key} className="px-2 text-small font-medium text-muted">
              {weekdayFormat.format(day.date)}
            </div>
          ))}
        </div>

        <div
          ref={gridRef}
          role="grid"
          aria-label={monthFormat.format(selected)}
          onKeyDown={onGridKeyDown}
          className="grid min-h-0 flex-1"
          style={{ gridTemplateRows: `repeat(${weeks.length}, minmax(0, 1fr))` }}
        >
          {weeks.map((week) => (
            <div key={week[0].key} role="row" className="grid min-h-0 grid-cols-7 border-b border-border">
              {week.map((day) => {
                const list = byDay.get(day.key) ?? [];
                const dayEventList = eventDays.get(day.key) ?? [];
                const isSelected = day.key === selectedKey;
                const isToday = day.key === todayKey;
                const count = list.length;
                // Events first (they are the plan), then recordings; filled dots are recordings.
                const items = [
                  ...dayEventList.map((e) => ({ key: `e-${e.provider}-${e.id}`, title: e.title, recording: false })),
                  ...list.map((m) => ({ key: m.id, title: m.title, recording: true })),
                ];
                const shown = items.slice(0, items.length > MAX_IN_CELL ? MAX_IN_CELL - 1 : MAX_IN_CELL);
                const eventsLabel =
                  dayEventList.length === 0
                    ? ''
                    : dayEventList.length === 1
                      ? ', 1 event'
                      : `, ${dayEventList.length} events`;
                return (
                  <div
                    key={day.key}
                    role="gridcell"
                    aria-selected={isSelected}
                    className="min-w-0 border-r border-border last:border-r-0"
                  >
                    <button
                      type="button"
                      data-day={day.key}
                      tabIndex={isSelected ? 0 : -1}
                      onClick={() => select(day.date)}
                      aria-label={`${dayLabelFormat.format(day.date)}, ${count === 0 ? 'no meetings' : count === 1 ? '1 meeting' : `${count} meetings`}${eventsLabel}`}
                      className={clsx(
                        'flex h-full w-full min-w-0 flex-col gap-1 overflow-hidden p-1.5 text-left transition-colors duration-150 ease-out',
                        'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink',
                        isSelected ? 'bg-fill-strong' : 'hover:bg-fill',
                      )}
                    >
                      <span
                        className={clsx(
                          'inline-flex size-6 shrink-0 items-center justify-center rounded-full text-footnote tabular-nums',
                          isToday ? 'bg-ink font-semibold text-bg' : day.inMonth ? 'text-ink' : 'text-muted',
                        )}
                      >
                        {day.date.getDate()}
                      </span>
                      {shown.map((item) => (
                        <span
                          key={item.key}
                          className={clsx(
                            'flex min-w-0 items-baseline gap-1 text-small',
                            day.inMonth ? 'text-ink' : 'text-muted',
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className={clsx(
                              'mt-[5px] size-1.5 shrink-0 self-start rounded-full',
                              item.recording ? 'bg-ink' : 'border border-ink',
                            )}
                          />
                          <span className="min-w-0 truncate">{item.title || 'Untitled'}</span>
                        </span>
                      ))}
                      {items.length > MAX_IN_CELL && (
                        <span className="text-small text-muted">{items.length - shown.length} more</span>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </section>

      <aside
        aria-label="Meetings on the selected day"
        className="flex max-h-56 shrink-0 flex-col border-t border-border lg:max-h-none lg:w-72 lg:border-l lg:border-t-0"
      >
        <h2 className="shrink-0 px-5 pb-3 pt-4 text-title text-ink lg:pt-6">{dayTitleFormat.format(selected)}</h2>
        <div className="custom-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto pb-4">
          {problems.map((problem) => (
            <p key={problem} role="status" className="px-5 pb-2 text-small text-muted">
              {problem}
            </p>
          ))}
          {dayEvents.length > 0 && (
            <>
              <h3 className="px-5 pb-1 text-footnote font-semibold text-muted">Calendar</h3>
              <ul className="flex flex-col gap-px px-3 pb-3">
                {dayEvents.map((event) => (
                  <li key={`${event.provider}-${event.id}`}>
                    <button
                      type="button"
                      disabled={!event.url}
                      onClick={() => event.url && void invoke('api_open_web_link', { url: event.url })}
                      title={
                        event.url ? `Open in ${event.provider === 'google' ? 'Google Calendar' : 'Outlook'}` : undefined
                      }
                      className="flex w-full min-w-0 flex-col rounded-control px-2.5 py-2 text-left transition-colors duration-150 ease-out enabled:hover:bg-fill"
                    >
                      <span className="truncate text-body text-ink">{event.title || 'Untitled'}</span>
                      <span className="truncate text-small text-muted">{eventMeta(event)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <h3 className="px-5 pb-1 text-footnote font-semibold text-muted">Recordings</h3>
            </>
          )}
          {dayMeetings.length === 0 ? (
            <p className="px-5 text-body text-muted">No meetings on this day.</p>
          ) : (
            <ul className="flex flex-col gap-px px-3">
              {dayMeetings.map((meeting) => {
                const meta = [
                  meeting.createdAt ? timeFormat.format(new Date(meeting.createdAt)) : null,
                  formatLength(meeting.durationSeconds),
                  folderPath(folders, meeting.folderId),
                ].filter(Boolean);
                return (
                  <li key={meeting.id}>
                    <button
                      type="button"
                      onClick={() => openMeeting(meeting)}
                      className="flex w-full min-w-0 flex-col rounded-control px-2.5 py-2 text-left transition-colors duration-150 ease-out hover:bg-fill"
                    >
                      <span className="truncate text-body text-ink">{meeting.title || 'Untitled'}</span>
                      <span className="truncate text-small text-muted">{meta.join(' · ')}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
