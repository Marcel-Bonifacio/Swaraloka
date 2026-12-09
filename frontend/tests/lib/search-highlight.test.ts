import { describe, expect, test } from 'bun:test';
import { highlightParts } from '../../src/lib/search-highlight';

describe('highlightParts', () => {
  test('marks every word of the query, ignoring case', () => {
    expect(highlightParts('The Budget for the launch', 'budget LAUNCH')).toEqual([
      { text: 'The ', hit: false },
      { text: 'Budget', hit: true },
      { text: ' for the ', hit: false },
      { text: 'launch', hit: true },
    ]);
  });

  test('prefers the longer word and treats symbols literally', () => {
    expect(highlightParts('Q3 (plan) planning', 'plan planning (plan)')).toEqual([
      { text: 'Q3 ', hit: false },
      { text: '(plan)', hit: true },
      { text: ' ', hit: false },
      { text: 'planning', hit: true },
    ]);
  });

  test('returns the text unmarked for an empty query', () => {
    expect(highlightParts('Notes', '  ')).toEqual([{ text: 'Notes', hit: false }]);
    expect(highlightParts('', 'x')).toEqual([]);
  });
});
