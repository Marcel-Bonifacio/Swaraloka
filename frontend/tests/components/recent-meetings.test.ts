import { afterAll, describe, expect, mock, test } from 'bun:test';

const originals = await Promise.all(
  ['@tauri-apps/api/core', '@tauri-apps/api/event'].map(async (path) => [path, { ...(await import(path)) }] as const),
);
afterAll(() => {
  for (const [path, exports] of originals) mock.module(path, () => exports);
});
mock.module('@tauri-apps/api/core', () => ({ invoke: mock(async () => null) }));
mock.module('@tauri-apps/api/event', () => ({ listen: mock(async () => () => {}) }));

const { newestMeetings, recentMeetingLabel } = await import('../../src/components/home/RecordStage');

const time = (date: Date) =>
  new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(date);

describe('newestMeetings', () => {
  test('sorts newest first, drops the placeholder meeting and keeps five', () => {
    const meetings = [
      { id: 'intro-call', title: '+ New Call' },
      ...Array.from({ length: 7 }, (_, i) => ({
        id: `m${i}`,
        title: `Meeting ${i}`,
        createdAt: new Date(2026, 11, 1 + i, 10, 0).toISOString(),
      })),
    ];
    expect(newestMeetings(meetings).map((m) => m.id)).toEqual(['m6', 'm5', 'm4', 'm3', 'm2']);
  });

  test('keeps the given order when no creation dates are known', () => {
    const meetings = [
      { id: 'b', title: 'B' },
      { id: 'a', title: 'A' },
    ];
    expect(newestMeetings(meetings).map((m) => m.id)).toEqual(['b', 'a']);
  });

  test('puts meetings without a date last', () => {
    const meetings = [
      { id: 'undated', title: 'Undated' },
      { id: 'dated', title: 'Dated', createdAt: new Date(2026, 11, 1).toISOString() },
    ];
    expect(newestMeetings(meetings).map((m) => m.id)).toEqual(['dated', 'undated']);
  });
});

describe('recentMeetingLabel', () => {
  const now = new Date(2026, 11, 8, 22, 0);

  test('labels today and yesterday with the time', () => {
    const today = new Date(2026, 11, 8, 21, 47);
    const yesterday = new Date(2026, 11, 7, 9, 5);
    expect(recentMeetingLabel(today.toISOString(), now)).toBe(`Today, ${time(today)}`);
    expect(recentMeetingLabel(yesterday.toISOString(), now)).toBe(`Yesterday, ${time(yesterday)}`);
  });

  test('uses the date for older meetings and adds the year when it differs', () => {
    const earlier = new Date(2026, 11, 3, 14, 10);
    const lastYear = new Date(2025, 11, 3, 14, 10);
    const label = recentMeetingLabel(earlier.toISOString(), now);
    const lastYearLabel = recentMeetingLabel(lastYear.toISOString(), now);
    expect(label).toEndWith(`, ${time(earlier)}`);
    expect(label).not.toContain('2026');
    expect(lastYearLabel).toContain('2025');
  });

  test('returns null for a missing or invalid date', () => {
    expect(recentMeetingLabel(undefined, now)).toBeNull();
    expect(recentMeetingLabel('not a date', now)).toBeNull();
  });
});
