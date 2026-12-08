import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { ModelConfig } from '../../src/components/ModelSettingsModal';

// Bun shares module mocks between test files; restore them after this suite.
const mocked = [
  '@tauri-apps/api/core',
  'sonner',
  '../../src/contexts/ConfigContext',
  '../../src/contexts/OllamaDownloadContext',
  '../../src/components/BuiltInModelManager',
];
const originals = await Promise.all(mocked.map(async path => [path, { ...await import(path) }] as const));
afterAll(() => { for (const [path, exports] of originals) mock.module(path, () => exports); });

mock.module('@tauri-apps/api/core', () => ({ invoke: mock(async () => []) }));
mock.module('sonner', () => ({ toast: { info: () => {}, error: () => {}, success: () => {}, warning: () => {} } }));
let liveConfig: { modelConfig: ModelConfig; setModelConfig: (c: ModelConfig | ((p: ModelConfig) => ModelConfig)) => void } | undefined;
mock.module('../../src/contexts/ConfigContext', () => ({
  useConfig: () => ({ ...liveConfig, providerApiKeys: {}, updateProviderApiKey: () => {} }),
}));
mock.module('../../src/contexts/OllamaDownloadContext', () => ({
  useOllamaDownload: () => ({ isDownloading: () => false, getProgress: () => undefined, downloadingModels: new Set() }),
}));
mock.module('../../src/components/BuiltInModelManager', () => ({ BuiltInModelManager: () => null }));

const { ModelSettingsModal } = await import('../../src/components/ModelSettingsModal');

const saved: ModelConfig = { provider: 'builtin-ai', model: 'gemma3:1b', whisperModel: 'large-v3' };

function Harness({ open, onSave, onCancel }: { open: boolean; onSave: (c: ModelConfig) => void; onCancel: () => void }) {
  const [modelConfig, setModelConfig] = useState<ModelConfig>(saved);
  liveConfig = { modelConfig, setModelConfig };
  return open ? (
    <ModelSettingsModal
      modelConfig={modelConfig}
      setModelConfig={setModelConfig}
      onSave={onSave}
      onCancel={onCancel}
      skipInitialFetch
      layout="dialog"
    />
  ) : null;
}

let renderer: ReactTestRenderer | undefined;
const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
});
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
  store.clear();
});
afterAll(() => Reflect.deleteProperty(globalThis, 'localStorage'));

async function openAndPickOpenAI(onSave = mock(() => {}), onCancel = mock(() => {})) {
  await act(async () => {
    renderer = create(<Harness open onSave={onSave} onCancel={onCancel} />);
  });
  const select = renderer!.root.find(n => n.type === 'select');
  await act(async () => select.props.onChange({ target: { value: 'openai' } }));
  expect(liveConfig!.modelConfig.provider).toBe('openai');
  return { onSave, onCancel };
}

type Node = ReactTestRenderer['root'];
const textOf = (n: Node | string): string => typeof n === 'string' ? n : n.children.map(textOf).join('');
function button(label: string) {
  return renderer!.root.find(n => n.type === 'button' && textOf(n).trim() === label);
}

test('Cancel puts back the provider that was active when the dialog opened', async () => {
  const { onCancel } = await openAndPickOpenAI();
  await act(async () => button('Cancel').props.onClick());
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(liveConfig!.modelConfig.provider).toBe('builtin-ai');
  expect(liveConfig!.modelConfig.model).toBe('gemma3:1b');
});

test('closing the dialog without saving (Escape or outside click) also puts it back', async () => {
  const { onSave, onCancel } = await openAndPickOpenAI();
  await act(async () => renderer!.update(<Harness open={false} onSave={onSave} onCancel={onCancel} />));
  expect(liveConfig!.modelConfig.provider).toBe('builtin-ai');
});

test('Save keeps the new provider after the dialog closes', async () => {
  const { onSave, onCancel } = await openAndPickOpenAI();
  await act(async () => button('Save').props.onClick());
  expect(onSave).toHaveBeenCalledTimes(1);
  expect((onSave.mock.calls[0] as unknown as [ModelConfig])[0].provider).toBe('openai');
  await act(async () => renderer!.update(<Harness open={false} onSave={onSave} onCancel={onCancel} />));
  expect(liveConfig!.modelConfig.provider).toBe('openai');
});
