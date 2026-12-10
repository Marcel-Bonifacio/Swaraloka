import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

const mocked = ['@tauri-apps/api/core', '@tauri-apps/api/event', 'sonner'];
const originals = await Promise.all(mocked.map(async (path) => [path, { ...(await import(path)) }] as const));
afterAll(() => {
  for (const [path, exports] of originals) mock.module(path, () => exports);
});

let runningFor: string | null = 'm1';
let beforeStatus: (() => void) | null = null;
const handlers = new Map<string, (event: { payload: Record<string, unknown> }) => void>();
const toasts: string[] = [];
mock.module('@tauri-apps/api/core', () => ({
  invoke: mock(async () => {
    beforeStatus?.();
    return runningFor;
  }),
}));
mock.module('@tauri-apps/api/event', () => ({
  listen: mock(async (name: string, handler: (event: { payload: Record<string, unknown> }) => void) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  }),
}));
const record = (kind: string) => (message: string) => toasts.push(`${kind}: ${message}`);
mock.module('sonner', () => ({
  toast: Object.assign(record('note'), {
    loading: record('loading'),
    success: record('success'),
    dismiss: () => toasts.push('dismiss'),
  }),
}));
const { useSecondPass } = await import('../../src/hooks/useSecondPass');

let renderer: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  handlers.clear();
  toasts.length = 0;
  runningFor = 'm1';
  beforeStatus = null;
});

const states: string[] = [];
function Probe({ meetingId, enabled, onUpdated }: { meetingId: string; enabled: boolean; onUpdated: () => void }) {
  states.push(useSecondPass(meetingId, enabled, onUpdated));
  return null;
}

async function mount(props: { meetingId: string; enabled: boolean; onUpdated: () => void }) {
  states.length = 0;
  await act(async () => {
    renderer = create(<Probe {...props} />);
  });
}

const emit = async (name: string, payload: Record<string, unknown>) => {
  await act(async () => handlers.get(name)?.({ payload }));
};

test('holds until the second pass for this meeting finishes, then refreshes the transcript', async () => {
  const onUpdated = mock(() => {});
  await mount({ meetingId: 'm1', enabled: true, onUpdated });
  expect(states[0]).toBe('checking');
  expect(states.at(-1)).toBe('running');

  await emit('retranscription-progress', { meeting_id: 'other', progress_percentage: 50 });
  await emit('retranscription-progress', { meeting_id: 'm1', progress_percentage: 42.4 });
  expect(toasts).toEqual(['loading: Improving the transcript…', 'loading: Improving the transcript… 42%']);
  expect(states.at(-1)).toBe('running');

  await emit('retranscription-complete', { meeting_id: 'm1' });
  expect(states.at(-1)).toBe('idle');
  expect(onUpdated).toHaveBeenCalledTimes(1);
  expect(toasts.at(-1)).toBe('success: Transcript updated.');
});

test('a stopped pass keeps the first transcript and lets the summary go ahead', async () => {
  const onUpdated = mock(() => {});
  await mount({ meetingId: 'm1', enabled: true, onUpdated });
  await emit('retranscription-error', { meeting_id: 'm1', error: 'cancelled' });
  expect(states.at(-1)).toBe('idle');
  expect(onUpdated).not.toHaveBeenCalled();
  expect(toasts.at(-1)).toBe("note: Couldn't finish the second pass. The first transcript is kept.");
});

test('is idle at once when no pass runs for this meeting or it was not just recorded', async () => {
  runningFor = 'another';
  await mount({ meetingId: 'm1', enabled: true, onUpdated: () => {} });
  expect(states.at(-1)).toBe('idle');
  expect(toasts).toEqual([]);
  // A manual re-transcription of the same meeting is not this hook's business.
  await emit('retranscription-complete', { meeting_id: 'm1' });
  expect(toasts).toEqual([]);

  await act(async () => renderer?.unmount());
  await mount({ meetingId: 'm1', enabled: false, onUpdated: () => {} });
  expect(states.length > 0 && states.every((state) => state === 'idle')).toBe(true);
});

test('a pass that stops without a result lets the summary go ahead', async () => {
  const onUpdated = mock(() => {});
  await mount({ meetingId: 'm1', enabled: true, onUpdated });
  expect(states.at(-1)).toBe('running');
  await emit('second-pass-finished', { meeting_id: 'm1' });
  expect(states.at(-1)).toBe('idle');
  expect(onUpdated).not.toHaveBeenCalled();
  expect(toasts.at(-1)).toContain("Couldn't finish the second pass");
});

test('a pass that finishes while the page is asking still refreshes the transcript', async () => {
  const onUpdated = mock(() => {});
  // The status still names the meeting: the job clears it just after it reports.
  beforeStatus = () => handlers.get('retranscription-complete')?.({ payload: { meeting_id: 'm1' } });
  await mount({ meetingId: 'm1', enabled: true, onUpdated });
  expect(states.at(-1)).toBe('idle');
  expect(onUpdated).toHaveBeenCalledTimes(1);
});
