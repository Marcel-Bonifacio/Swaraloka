import { afterAll, describe, expect, mock, test } from 'bun:test';

const originalCore = { ...(await import('@tauri-apps/api/core')) };
afterAll(() => {
  mock.module('@tauri-apps/api/core', () => originalCore);
});
const invoke = mock(async () => ({ answer: 'Friday [1].', sources: [] }));
mock.module('@tauri-apps/api/core', () => ({ ...originalCore, invoke }));

const { askMeetings, cancelAsk, clock, loadLastExchange, saveLastExchange, shownSources, sourcePlace } =
  await import('../../src/lib/ask');

function source(number: number, cited: boolean, extra: Partial<Record<string, unknown>> = {}) {
  return {
    number,
    cited,
    meetingId: `m${number}`,
    meetingTitle: `Meeting ${number}`,
    meetingDate: '2026-12-01T10:00:00Z',
    kind: 'transcript' as const,
    atSeconds: 65,
    text: 'We ship on Friday.',
    ...extra,
  };
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe('ask', () => {
  test('calls the native commands with the question', async () => {
    await askMeetings('When do we ship?');
    expect(invoke).toHaveBeenCalledWith('api_ask_meetings', { question: 'When do we ship?' });
    await cancelAsk();
    expect(invoke).toHaveBeenCalledWith('api_ask_cancel');
  });

  test('shows cited sources, or all when none are cited', () => {
    expect(shownSources([source(1, false), source(2, true)]).map((s) => s.number)).toEqual([2]);
    expect(shownSources([source(1, false), source(2, false)]).map((s) => s.number)).toEqual([1, 2]);
    expect(shownSources([])).toEqual([]);
  });

  test('formats where a passage comes from', () => {
    expect(clock(65.9)).toBe('1:05');
    expect(clock(3725)).toBe('1:02:05');
    expect(clock(-1)).toBe('0:00');
    expect(sourcePlace(source(1, true), 'en-GB')).toBe('1 Dec 2026 · 1:05');
    expect(sourcePlace(source(1, true, { kind: 'summary' }), 'en-GB')).toBe('1 Dec 2026 · Summary');
    expect(sourcePlace(source(1, true, { atSeconds: null }), 'en-GB')).toBe('1 Dec 2026');
    expect(sourcePlace(source(1, true, { meetingDate: 'not a date' }), 'en-GB')).toBe('not a date · 1:05');
  });

  test('keeps the last exchange and ignores anything malformed', () => {
    const storage = memoryStorage();
    expect(loadLastExchange(storage)).toBeNull();
    const exchange = { question: 'q', result: { answer: 'a [1]', sources: [source(1, true)] } };
    saveLastExchange(exchange, storage);
    expect(loadLastExchange(storage)).toEqual(exchange);
    saveLastExchange(null, storage);
    expect(loadLastExchange(storage)).toBeNull();
    storage.setItem('swaraloka.ask.last', '{"question":1}');
    expect(loadLastExchange(storage)).toBeNull();
    storage.setItem('swaraloka.ask.last', 'not json');
    expect(loadLastExchange(storage)).toBeNull();
  });
});
