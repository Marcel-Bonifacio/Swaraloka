import React, { useState } from 'react';
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
const originals = await Promise.all(['@tauri-apps/api/core', '@tauri-apps/api/event',
  '../../src/components/onboarding/OnboardingContainer', '../../src/components/onboarding/OnboardingFinish'].map(async path =>
  [path, { ...await import(path) }] as const));
afterAll(() => { for (const [path, exports] of originals) mock.module(path, () => exports); });

const PARAKEET = 'parakeet-tdt-0.6b-v3-int8';
const listeners = new Map<string, Set<(event: { payload: any }) => void>>();
const emit = (name: string, payload: any) => { for (const fn of listeners.get(name) ?? []) fn({ payload }); };
const running = new Set<string>();
// Mirrors the native side: a second request for a running download emits an error event and rejects.
const download = (key: string, errorEvent: string, payload: any) => {
  if (running.has(key)) {
    emit(errorEvent, payload);
    return Promise.reject(new Error('Download already in progress'));
  }
  running.add(key);
  return new Promise(() => {});
};
const invoke = mock(async (command: string, args?: any) => {
  switch (command) {
    case 'parakeet_download_model':
      return download(`p:${args.modelName}`, 'parakeet-model-download-error',
        { modelName: args.modelName, error: `Download already in progress for model: ${args.modelName}` });
    case 'builtin_ai_download_model':
      return download(`s:${args.modelName}`, 'builtin-ai-download-progress',
        { model: args.modelName, progress: 0, status: 'error', error: 'Download already in progress' });
    case 'get_onboarding_status': return null;
    case 'builtin_ai_get_recommended_model': return 'gemma3:1b';
    case 'builtin_ai_is_model_ready': return false;
    case 'check_first_launch': return false;
    default: return undefined;
  }
});
mock.module('@tauri-apps/api/core', () => ({ invoke }));
mock.module('@tauri-apps/api/event', () => ({
  listen: async (name: string, fn: (event: { payload: any }) => void) => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name)!.add(fn);
    return () => listeners.get(name)!.delete(fn);
  },
}));
mock.module('../../src/components/onboarding/OnboardingContainer', () => ({
  OnboardingContainer: ({ children, footer }: any) => <div>{children}{footer}</div>,
}));
mock.module('../../src/components/onboarding/OnboardingFinish', () => ({
  OnboardingReady: () => null,
  useOnboardingFinish: () => ({ finish: async () => {}, finishing: false }),
}));
const { OnboardingProvider } = await import('../../src/contexts/OnboardingContext');
const { DownloadProgressStep } = await import('../../src/components/onboarding/steps/DownloadProgressStep');

let renderer: ReactTestRenderer | undefined;
afterEach(async () => { if (renderer) await act(async () => renderer!.unmount()); });

test('leaving the download step and coming back does not restart downloads or show an error', async () => {
  let setShown: (shown: boolean) => void = () => {};
  function Harness() {
    const [shown, set] = useState(true);
    setShown = set;
    return shown ? <DownloadProgressStep /> : null;
  }
  await act(async () => { renderer = create(<OnboardingProvider><Harness /></OnboardingProvider>); });
  await act(async () => {
    emit('parakeet-model-download-progress',
      { modelName: PARAKEET, progress: 40, downloaded_mb: 268, total_mb: 670, speed_mbps: 5, status: 'downloading' });
  });

  await act(async () => setShown(false));
  await act(async () => setShown(true));

  const calls = (name: string) => invoke.mock.calls.filter(([command]) => command === name).length;
  expect(calls('parakeet_download_model')).toBe(1);
  expect(calls('builtin_ai_download_model')).toBe(1);
  const text = JSON.stringify(renderer!.toJSON());
  expect(text).not.toContain("Couldn't download");
  expect(text).not.toContain('Try again');
  expect(text).toContain('40');
});
