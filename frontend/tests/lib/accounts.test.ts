import { describe, expect, test } from 'bun:test';
import {
  clock,
  currentEvent,
  eventsByDay,
  markdownToHtml,
  meetingMarkdown,
  transcriptRows,
  type CalendarEvent,
} from '@/lib/accounts';

const event = (id: string, start: string, end: string, all_day = false, title = id): CalendarEvent => ({
  provider: 'google',
  id,
  title,
  start,
  end,
  all_day,
  location: null,
  url: null,
});

describe('calendar events', () => {
  test('all-day events cover each of their days; timed ones their start day', () => {
    const local = (h: number, d = 10) => new Date(2026, 11, d, h).toISOString();
    const days = eventsByDay([
      event('standup', local(9), local(10)),
      event('trip', '2026-12-09', '2026-12-12', true),
      event('late', local(23), local(23, 11)),
    ]);
    expect(days.get('2026-12-09')?.map((e) => e.id)).toEqual(['trip']);
    expect(days.get('2026-12-10')?.map((e) => e.id)).toEqual(['trip', 'standup', 'late']);
    expect(days.get('2026-12-11')?.map((e) => e.id)).toEqual(['trip']);
    expect(days.has('2026-12-12')).toBe(false);
  });

  test('a broken all-day event fills at most a month', () => {
    const days = eventsByDay([event('x', '2026-01-01', '2027-01-01', true)]);
    expect(days.size).toBe(31);
  });

  test('the current event is the one going on, or starting within 10 minutes', () => {
    const now = new Date(2026, 11, 10, 9, 55);
    const at = (h: number, m = 0) => new Date(2026, 11, 10, h, m).toISOString();
    const events = [
      event('earlier', at(8), at(9)),
      event('long', at(9), at(11)),
      event('next', at(10), at(10, 30)),
      event('allday', '2026-12-10', '2026-12-11', true),
    ];
    expect(currentEvent(events, now)?.id).toBe('next');
    expect(currentEvent(events, new Date(2026, 11, 10, 9, 30))?.id).toBe('long');
    expect(currentEvent(events, new Date(2026, 11, 10, 12))).toBeNull();
    expect(currentEvent([event('untitled', at(9), at(11), false, ' ')], now)).toBeNull();
  });
});

describe('what gets sent', () => {
  const transcript = [
    { text: 'Hello *team*', audio_start_time: 5 },
    { text: '  ', audio_start_time: 9 },
    { text: 'Ship it', audio_start_time: 3725 },
  ];

  test('Markdown has the title, date, summary and escaped transcript', () => {
    const md = meetingMarkdown({ title: 'Sync #4', dateLabel: '9 Dec 2026', summaryMarkdown: '- one', transcript });
    expect(md).toContain('# Sync \\#4');
    expect(md).toContain('## Summary\n\n- one');
    expect(md).toContain('**00:05** Hello \\*team\\*  \n**1:02:05** Ship it');
    expect(meetingMarkdown({ title: '' })).toBe('# Untitled\n');
  });

  test('sheet rows skip empty lines', () => {
    expect(transcriptRows(transcript)).toEqual([
      ['Time', 'Text'],
      ['00:05', 'Hello *team*'],
      ['1:02:05', 'Ship it'],
    ]);
    expect(clock(59)).toBe('00:59');
  });

  test('HTML never passes raw HTML through', async () => {
    const html = await markdownToHtml(
      '# Hi\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1)) **bold** ![t](https://example.com/p.png)',
    );
    expect(html).toContain('<h1>Hi</h1>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('<img');
  });
});
