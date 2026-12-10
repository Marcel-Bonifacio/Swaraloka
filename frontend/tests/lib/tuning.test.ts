import { afterAll, beforeEach, expect, mock, test } from 'bun:test';

const originals = await Promise.all(
  ['@tauri-apps/api/core'].map(async (path) => [path, { ...(await import(path)) }] as const),
);
afterAll(() => {
  for (const [path, exports] of originals) mock.module(path, () => exports);
});

let settings: { words: unknown[]; secondPass: { provider: string; model: string } | null } = {
  words: [],
  secondPass: null,
};
let live: { provider: string; model: string } | null = { provider: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8' };
const calls: [string, unknown][] = [];
const invoke = mock(async (command: string, args?: unknown) => {
  calls.push([command, args]);
  if (command === 'tuning_get_settings') return settings;
  if (command === 'api_get_transcript_config') return live;
  if (command === 'tuning_start_second_pass') return true;
  throw new Error(`unexpected ${command}`);
});
mock.module('@tauri-apps/api/core', () => ({ invoke }));
const stored = new Map<string, string>();
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    },
  },
});
afterAll(() => Reflect.deleteProperty(globalThis, 'window'));

const { parseHeardAs, modelListProvider, shouldRunSecondPass, startSecondPass, isSummaryOwed, clearSummaryOwed } =
  await import('../../src/lib/tuning');

beforeEach(() => {
  calls.length = 0;
  settings = { words: [], secondPass: null };
  live = { provider: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8' };
});

test('splits other spellings on commas and drops blanks, one-letter and repeated ones', () => {
  expect(parseHeardAs(' swara  loka , Sward loca,, x, SWARA LOKA ')).toEqual(['swara loka', 'Sward loca']);
  expect(parseHeardAs('')).toEqual([]);
});

test('maps saved providers to the model list names', () => {
  expect(modelListProvider('localWhisper')).toBe('whisper');
  expect(modelListProvider('whisper')).toBe('whisper');
  expect(modelListProvider('parakeet')).toBe('parakeet');
  expect(modelListProvider('openai')).toBeNull();
  expect(modelListProvider(undefined)).toBeNull();
});

test('a second pass runs only with a model other than the live one', () => {
  const turbo = { provider: 'whisper', model: 'large-v3-turbo' };
  expect(shouldRunSecondPass(null, live)).toBe(false);
  expect(shouldRunSecondPass(turbo, live)).toBe(true);
  expect(shouldRunSecondPass(turbo, { provider: 'localWhisper', model: 'large-v3-turbo' })).toBe(false);
  expect(shouldRunSecondPass(turbo, null)).toBe(true);
});

test('starts the second pass after saving only when it applies', async () => {
  expect(await startSecondPass('m1', null)).toBe(false);
  expect(calls).toEqual([]);

  expect(await startSecondPass('m1', '/rec/m1')).toBe(false);
  expect(calls.some(([c]) => c === 'tuning_start_second_pass')).toBe(false);

  settings.secondPass = { provider: 'whisper', model: 'large-v3-turbo' };
  expect(await startSecondPass('m1', '/rec/m1')).toBe(true);
  expect(calls.at(-1)).toEqual(['tuning_start_second_pass', { meetingId: 'm1', folderPath: '/rec/m1' }]);

  live = { provider: 'localWhisper', model: 'large-v3-turbo' };
  calls.length = 0;
  expect(await startSecondPass('m1', '/rec/m1')).toBe(false);
  expect(calls.some(([c]) => c === 'tuning_start_second_pass')).toBe(false);
});

test('a started second pass leaves the summary owed until the meeting page makes it', async () => {
  stored.clear();
  settings = { words: [], secondPass: { provider: 'whisper', model: 'large-v3-turbo' } };
  live = { provider: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8' };
  expect(await startSecondPass('m9', '/rec/m9')).toBe(true);
  expect(isSummaryOwed('m9')).toBe(true);
  expect(isSummaryOwed('m8')).toBe(false);
  clearSummaryOwed('m9');
  expect(isSummaryOwed('m9')).toBe(false);
});
