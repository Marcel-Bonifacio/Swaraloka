import { describe, expect, test } from 'bun:test';
import { actionProblem, groupByMeeting, itemDetail, type ActionItem } from '../../src/lib/action-items';

const item = (over: Partial<ActionItem>): ActionItem => ({
  id: 'a',
  meeting_id: 'm1',
  meeting_title: 'Weekly sync',
  meeting_date: '2026-12-01T10:00:00Z',
  text: 'Draft notes',
  owner: null,
  due: null,
  done: false,
  source: 'summary',
  ...over,
});

describe('action items', () => {
  test('groups by meeting in arrival order, with hand-added items first', () => {
    const groups = groupByMeeting([
      item({ id: '1' }),
      item({ id: '2', meeting_id: 'm2', meeting_title: '  ' }),
      item({ id: '3' }),
      item({ id: '4', meeting_id: null, meeting_title: null, source: 'manual' }),
    ]);
    expect(groups.map((g) => [g.title, g.items.map((i) => i.id)])).toEqual([
      ['Added by you', ['4']],
      ['Weekly sync', ['1', '3']],
      ['Untitled', ['2']],
    ]);
  });

  test('shows owner and due date on one line', () => {
    expect(itemDetail({ owner: 'Ana', due: 'Friday' })).toBe('Ana · Friday');
    expect(itemDetail({ owner: 'Ana', due: null })).toBe('Ana');
    expect(itemDetail({ owner: ' ', due: 'Friday' })).toBe('Due Friday');
    expect(itemDetail({ owner: null, due: null })).toBeNull();
  });

  test('checks an item before saving', () => {
    expect(actionProblem('  ', '', '')).toBe('Write what needs doing.');
    expect(actionProblem('a'.repeat(501), '', '')).toBe('Keep it under 500 characters.');
    expect(actionProblem('Do it', 'a'.repeat(81), '')).toBe('Keep the owner under 80 characters.');
    expect(actionProblem('Do it', 'Ana', 'Friday')).toBeNull();
  });
});
