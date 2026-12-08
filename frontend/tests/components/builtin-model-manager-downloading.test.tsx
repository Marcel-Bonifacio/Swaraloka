import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
const originals = await Promise.all(['@tauri-apps/api/core', '@tauri-apps/api/event', 'sonner'].map(async path =>
  [path, { ...await import(path) }] as const));
afterAll(() => { for (const [path, exports] of originals) mock.module(path, () => exports); });

let listedStatus: Record<string, unknown> = { type: 'downloading', progress: 40 };
const invoke = mock(async (command: string) => {
  if (command === 'builtin_ai_list_models') {
    return [{ name: 'gemma3:1b', display_name: 'Gemma 3 1B', status: listedStatus, size_mb: 800, context_size: 0, description: '', gguf_file: '' }];
  }
  if (command === 'builtin_ai_download_model') throw 'Download already in progress';
  return null;
});
let progressHandler: ((event: { payload: Record<string, unknown> }) => void) | undefined;
const toastError = mock(() => {});
mock.module('@tauri-apps/api/core', () => ({ invoke }));
mock.module('@tauri-apps/api/event', () => ({
  listen: mock(async (_name: string, handler: typeof progressHandler) => { progressHandler = handler; return () => {}; }),
}));
mock.module('sonner', () => ({ toast: Object.assign(mock(() => {}), { error: toastError, success: mock(() => {}) }) }));
const { BuiltInModelManager } = await import('../../src/components/BuiltInModelManager');

let renderer: ReactTestRenderer | undefined;
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
  listedStatus = { type: 'downloading', progress: 40 };
  toastError.mockClear();
});

const buttonLabels = () => renderer!.root.findAll((node) => node.type === 'button').map((node) => String(node.props['aria-label'] ?? ''));

test('a model the app reports as downloading shows progress, not a Download button', async () => {
  await act(async () => {
    renderer = create(<BuiltInModelManager selectedModel="" onModelSelect={() => {}} />);
  });
  const row = renderer!.root.find((node) => node.props['data-state'] !== undefined);
  expect(row.props['data-state']).toBe('downloading');
  expect(buttonLabels().some((label) => label.startsWith('Download'))).toBe(false);
  expect(buttonLabels()).toContain('Cancel download of Gemma 3 1B');
});

test('a duplicate download request is not reported as a failure', async () => {
  listedStatus = { type: 'not_downloaded' };
  await act(async () => {
    renderer = create(<BuiltInModelManager selectedModel="" onModelSelect={() => {}} />);
  });
  const download = renderer!.root.find((node) => node.type === 'button' && node.props['aria-label'] === 'Download Gemma 3 1B');
  await act(async () => {
    progressHandler?.({ payload: { model: 'gemma3:1b', progress: 0, status: 'error', error: 'Download already in progress' } });
    await download.props.onClick();
  });
  expect(toastError).not.toHaveBeenCalled();
  const row = renderer!.root.find((node) => node.props['data-state'] !== undefined);
  expect(row.props['data-state']).toBe('downloading');
});
