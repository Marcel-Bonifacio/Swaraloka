import { describe, expect, test } from 'bun:test';
import {
  buildFolderTree,
  folderChoices,
  folderPath,
  formatLength,
  meetingsByDay,
  monthGrid,
  parseViewOptions,
  sortMeetings,
  type Folder,
} from '@/lib/meeting-organize';

const folder = (id: string, name: string, parent_id: string | null = null): Folder => ({
  id,
  name,
  parent_id,
  created_at: '2026-12-01T00:00:00Z',
});

const meetings = [
  { id: 'a', title: 'Budget review', createdAt: '2026-12-03T09:00:00', durationSeconds: 600 },
  { id: 'b', title: 'all hands', createdAt: '2026-12-05T15:00:00', durationSeconds: 3600, folderId: 'work' },
  { id: 'c', title: 'Client call 10', createdAt: '2026-12-05T09:30:00', folderId: 'clients' },
  { id: 'd', title: 'Client call 9', createdAt: '2026-11-30T11:00:00', durationSeconds: 1200, folderId: 'gone' },
];

describe('sortMeetings', () => {
  test('sorts by date, title and length', () => {
    expect(sortMeetings(meetings, 'newest').map((m) => m.id)).toEqual(['b', 'c', 'a', 'd']);
    expect(sortMeetings(meetings, 'oldest').map((m) => m.id)).toEqual(['d', 'a', 'c', 'b']);
    expect(sortMeetings(meetings, 'title').map((m) => m.id)).toEqual(['b', 'a', 'd', 'c']);
    expect(sortMeetings(meetings, 'longest').map((m) => m.id)).toEqual(['b', 'd', 'a', 'c']);
  });

  test('does not change the input', () => {
    const copy = [...meetings];
    sortMeetings(meetings, 'title');
    expect(meetings).toEqual(copy);
  });
});

describe('folders', () => {
  const folders = [folder('work', 'Work'), folder('clients', 'Clients', 'work'), folder('home', 'Archive')];

  test('nests folders and counts meetings inside them', () => {
    const tree = buildFolderTree(folders, meetings, 'newest');
    expect(tree.folders.map((n) => n.folder.name)).toEqual(['Archive', 'Work']);
    const work = tree.folders[1];
    expect(work.meetings.map((m) => m.id)).toEqual(['b']);
    expect(work.folders[0].meetings.map((m) => m.id)).toEqual(['c']);
    expect(work.total).toBe(2);
    // A meeting whose folder is gone shows at the top level.
    expect(tree.meetings.map((m) => m.id)).toEqual(['a', 'd']);
  });

  test('a cycle in stored folders does not hide them', () => {
    const tree = buildFolderTree([folder('x', 'X', 'y'), folder('y', 'Y', 'x')], [], 'newest');
    expect(tree.folders.map((n) => n.folder.id).sort()).toEqual(['x', 'y']);
  });

  test('lists folders for moving, without a folder and its subfolders', () => {
    expect(folderChoices(folders)).toEqual([
      { id: 'home', name: 'Archive', depth: 0 },
      { id: 'work', name: 'Work', depth: 0 },
      { id: 'clients', name: 'Clients', depth: 1 },
    ]);
    expect(folderChoices(folders, 'work').map((f) => f.id)).toEqual(['home']);
    expect(folderPath(folders, 'clients')).toBe('Work / Clients');
    expect(folderPath(folders, null)).toBeNull();
  });
});

describe('calendar', () => {
  test('a month is whole weeks starting on the chosen day', () => {
    const monday = monthGrid(2026, 11, 1); // December 2026 starts on a Tuesday
    expect(monday.length).toBe(5);
    expect(monday[0][0].key).toBe('2026-11-30');
    expect(monday[0][0].inMonth).toBe(false);
    expect(monday[0][1].key).toBe('2026-12-01');
    expect(monday[4][6].key).toBe('2027-01-03');
    const sunday = monthGrid(2026, 11, 0);
    expect(sunday[0][0].key).toBe('2026-11-29');
    expect(monthGrid(2027, 1, 1).length).toBe(4); // February 2027 starts on a Monday
  });

  test('meetings are grouped by local day in start order', () => {
    const days = meetingsByDay(meetings);
    expect(days.get('2026-12-05')?.map((m) => m.id)).toEqual(['c', 'b']);
    expect(days.get('2026-11-30')?.map((m) => m.id)).toEqual(['d']);
    expect(meetingsByDay([{ id: 'x', title: 'x' }]).size).toBe(0);
  });
});

test('saved view options ignore unknown values', () => {
  expect(parseViewOptions('{"groupBy":"folder","sortBy":"title"}')).toEqual({ groupBy: 'folder', sortBy: 'title' });
  expect(parseViewOptions('{"groupBy":"color","sortBy":1}')).toEqual({ groupBy: 'date', sortBy: 'newest' });
  expect(parseViewOptions('not json')).toEqual({ groupBy: 'date', sortBy: 'newest' });
});

test('lengths read as minutes and hours', () => {
  expect(formatLength(20)).toBe('1 min');
  expect(formatLength(42 * 60)).toBe('42 min');
  expect(formatLength(65 * 60)).toBe('1 h 5 min');
  expect(formatLength(7200)).toBe('2 h');
  expect(formatLength(null)).toBeNull();
});
