import { describe, expect, test } from 'bun:test';
import { bookmarkShortcutLabel, markedSegmentIds } from '@/lib/bookmarks';

const lines = [
  { id: 'a', timestamp: 5 },
  { id: 'b', timestamp: 20 },
  { id: 'c', timestamp: 40 },
];

describe('markedSegmentIds', () => {
  test('marks the line each moment falls in', () => {
    expect([...markedSegmentIds(lines, [25, 41, 20])].sort()).toEqual(['b', 'c']);
  });

  test('a moment before the first line marks the first line', () => {
    expect([...markedSegmentIds(lines, [1])]).toEqual(['a']);
  });

  test('while more lines are loading, later moments wait for them', () => {
    expect([...markedSegmentIds(lines, [10, 90], false)]).toEqual(['a']);
    expect([...markedSegmentIds(lines, [10, 90], true)].sort()).toEqual(['a', 'c']);
  });

  test('nothing to mark', () => {
    expect(markedSegmentIds([], [3]).size).toBe(0);
    expect(markedSegmentIds(lines, []).size).toBe(0);
  });
});

test('shortcut label follows the platform', () => {
  expect(bookmarkShortcutLabel('MacIntel')).toBe('⇧⌘B');
  expect(bookmarkShortcutLabel('Win32')).toBe('Ctrl+Shift+B');
});
