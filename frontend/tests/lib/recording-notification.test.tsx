import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';

const originals = await Promise.all(
  ['sonner', '@tauri-apps/plugin-store', '@tauri-apps/api/event'].map(
    async (path) => [path, { ...(await import(path)) }] as const,
  ),
);
afterAll(() => {
  for (const [path, exports] of originals) mock.module(path, () => exports);
});

let nextId = 0;
const toast = Object.assign(
  mock((..._args: unknown[]) => `toast-${++nextId}`),
  { dismiss: mock((_id?: unknown) => {}) },
);
mock.module('sonner', () => ({ toast }));

// The preference load can be held open to simulate a stop that lands while it is loading.
let releaseLoad: (() => void) | null = null;
let holdLoad = false;
let showPreference: boolean | undefined = true;
mock.module('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async () => {
      if (holdLoad) await new Promise<void>((resolve) => (releaseLoad = resolve));
      return { get: async () => showPreference, set: async () => {}, save: async () => {} };
    },
  },
}));

const handlers = new Map<string, () => void>();
const unlisten = mock(() => {});
mock.module('@tauri-apps/api/event', () => ({
  listen: mock(async (name: string, handler: () => void) => {
    handlers.set(name, handler);
    return unlisten;
  }),
}));

const { showRecordingNotification, dismissRecordingNotification } = await import(
  '../../src/lib/recordingNotification'
);

beforeEach(() => {
  dismissRecordingNotification();
  toast.mockClear();
  toast.dismiss.mockClear();
  unlisten.mockClear();
  handlers.clear();
  holdLoad = false;
  releaseLoad = null;
  showPreference = true;
});

describe('recording consent reminder', () => {
  test('shows the plain reminder and closes it when the stop flow dismisses it', async () => {
    await showRecordingNotification();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toBe('Let everyone know this meeting is being recorded.');
    const id = toast.mock.results[0].value;

    dismissRecordingNotification();
    expect(toast.dismiss).toHaveBeenCalledWith(id);
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  test('closes when the native recording-stopped event fires', async () => {
    await showRecordingNotification();
    const id = toast.mock.results[0].value;
    const onStopped = handlers.get('recording-stopped');
    expect(onStopped).toBeDefined();

    onStopped!();
    expect(toast.dismiss).toHaveBeenCalledWith(id);
  });

  test('does not appear when the recording stops while the preference is loading', async () => {
    holdLoad = true;
    const pending = showRecordingNotification();
    for (let i = 0; i < 50 && !releaseLoad; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(releaseLoad).not.toBeNull();
    dismissRecordingNotification();
    releaseLoad?.();
    await pending;

    expect(toast).not.toHaveBeenCalled();
  });

  test('respects "Don\'t show again"', async () => {
    showPreference = false;
    await showRecordingNotification();
    expect(toast).not.toHaveBeenCalled();
  });
});
