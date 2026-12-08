import { afterEach, beforeAll, describe, expect, test } from 'bun:test';

// Minimal sessionStorage for the remembered display title (bun has none by default).
beforeAll(() => {
  if (typeof globalThis.sessionStorage === 'undefined') {
    const data = new Map<string, string>();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, String(value)),
      removeItem: (key: string) => void data.delete(key),
    };
  }
});

const {
  displayTitleFor,
  forgetDisplayTitle,
  friendlyMeetingTitle,
  generateMeetingTitle,
  getDraftMeetingTitle,
  MAX_BACKEND_TITLE_BYTES,
  rememberDisplayTitle,
  resolveMeetingTitles,
  setDraftMeetingTitle,
  truncateUtf8,
} = await import('../../src/lib/meetingTitle');

const NOW = new Date(2026, 11, 8, 9, 5, 7);

afterEach(() => {
  setDraftMeetingTitle('');
  forgetDisplayTitle();
});

describe('meeting titles for new recordings', () => {
  test('no typed title keeps the filesystem-safe backend name and shows a friendly date', () => {
    const titles = resolveMeetingTitles(undefined, NOW);
    expect(titles).toEqual({
      displayTitle: friendlyMeetingTitle(NOW),
      backendName: 'Meeting 08_12_26_09_05_07',
      typed: false,
    });
    expect(generateMeetingTitle(NOW)).toBe('Meeting 08_12_26_09_05_07');
    expect(titles.displayTitle).not.toBe(titles.backendName);
    expect(titles.displayTitle.startsWith('Meeting ')).toBe(true);
  });

  test('the friendly title uses Intl for the local date and time without seconds', () => {
    expect(friendlyMeetingTitle(NOW, 'en-GB')).toBe('Meeting 8 Dec 2026, 09:05');
    expect(friendlyMeetingTitle(new Date(2026, 11, 8, 21, 47, 59), 'en-GB')).toBe('Meeting 8 Dec 2026, 21:47');
    // Other locales keep their own order and clock, still without seconds.
    expect(friendlyMeetingTitle(NOW, 'en-US')).toBe('Meeting Dec 8, 2026, 09:05 AM');
  });

  test('a generated backend name maps back to the friendly title once remembered', () => {
    const titles = resolveMeetingTitles(undefined, NOW);
    rememberDisplayTitle(titles.backendName, titles.displayTitle);
    expect(displayTitleFor('Meeting 08_12_26_09_05_07')).toBe(titles.displayTitle);
    expect(displayTitleFor('Meeting 08_12_26_09_05_08')).toBe('Meeting 08_12_26_09_05_08');
  });

  test('a typed title gets a seconds suffix for the backend only', () => {
    const first = resolveMeetingTitles('  Standup ', NOW);
    const second = resolveMeetingTitles('Standup', new Date(2026, 11, 8, 9, 5, 40));
    expect(first.displayTitle).toBe('Standup');
    expect(first.backendName).toBe('Standup_09_05_07');
    expect(second.backendName).not.toBe(first.backendName);
  });

  test('the Home draft is used when no title is passed', () => {
    setDraftMeetingTitle('Weekly sync');
    expect(getDraftMeetingTitle()).toBe('Weekly sync');
    expect(resolveMeetingTitles(undefined, NOW).displayTitle).toBe('Weekly sync');
  });

  test('the remembered display title maps back from the backend name only', () => {
    rememberDisplayTitle('Standup_09_05_07', 'Standup');
    expect(displayTitleFor('Standup_09_05_07')).toBe('Standup');
    expect(displayTitleFor('Other_10_00_00')).toBe('Other_10_00_00');
    expect(displayTitleFor(null)).toBeNull();
    forgetDisplayTitle();
    expect(displayTitleFor('Standup_09_05_07')).toBe('Standup_09_05_07');
  });

  test('a start that loses the race puts back the live recording title', () => {
    rememberDisplayTitle('Standup_21_47_03', 'Standup');
    const undoLoser = rememberDisplayTitle('Standup_21_47_04', 'Standup');
    undoLoser(); // backend rejected the second start: already in progress
    expect(displayTitleFor('Standup_21_47_03')).toBe('Standup');
    expect(displayTitleFor('Standup_21_47_04')).toBe('Standup_21_47_04');
  });

  test('an earlier start that loses does not remove the winner title', () => {
    const undoLoser = rememberDisplayTitle('Standup_21_47_03', 'Standup');
    rememberDisplayTitle('Review_21_47_04', 'Review');
    undoLoser(); // the later start won; the earlier one was rejected
    expect(displayTitleFor('Review_21_47_04')).toBe('Review');
  });

  test('a failed start with no earlier entry leaves nothing behind', () => {
    const undo = rememberDisplayTitle('Standup_09_05_07', 'Standup');
    undo();
    expect(sessionStorage.getItem('recording_display_title')).toBeNull();
  });

  test('a long typed title is cut by bytes for the folder name but kept whole for display', () => {
    const typed = '会議'.repeat(100); // 200 characters, 600 UTF-8 bytes
    const { displayTitle, backendName } = resolveMeetingTitles(typed, NOW);
    expect(displayTitle).toBe(typed);
    const typedPart = backendName.slice(0, -'_09_05_07'.length);
    expect(backendName.endsWith('_09_05_07')).toBe(true);
    expect(new TextEncoder().encode(typedPart).length).toBeLessThanOrEqual(MAX_BACKEND_TITLE_BYTES);
    expect(typed.startsWith(typedPart)).toBe(true);
  });

  test('truncateUtf8 never splits a character', () => {
    expect(truncateUtf8('abc', 10)).toBe('abc');
    expect(truncateUtf8('ab😀c', 5)).toBe('ab');
    expect(truncateUtf8('ab😀c', 6)).toBe('ab😀');
    expect(truncateUtf8('é'.repeat(10), 5)).toBe('éé');
  });
});
