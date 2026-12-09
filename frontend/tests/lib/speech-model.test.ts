import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';

let models: { name: string; status: unknown }[] = [];
let tier: unknown = null;
const calls: string[] = [];
const invoke = mock(async (command: string): Promise<unknown> => {
  calls.push(command);
  if (command.endsWith('_init')) return undefined;
  if (command.endsWith('_get_available_models')) return models;
  if (command === 'get_memory_tier') {
    if (!tier) throw new Error('not available');
    return tier;
  }
  throw new Error(`Unexpected command: ${command}`);
});
const originalCore = { ...(await import('@tauri-apps/api/core')) };
mock.module('@tauri-apps/api/core', () => ({ invoke }));
afterAll(() => {
  mock.module('@tauri-apps/api/core', () => originalCore);
});

const {
  DEFAULT_SPEECH_MODEL,
  describeSpeechModel,
  isSpeechModelDownloading,
  isSpeechModelReady,
  loadTierSpeechModel,
  speechDownloadEvents,
} = await import('../../src/lib/speech-model');

beforeEach(() => {
  models = [];
  tier = null;
  calls.length = 0;
});

describe('speech model', () => {
  test('describes the tier models with a name and size', () => {
    expect(describeSpeechModel('localWhisper', 'small-q5_1')).toEqual({
      provider: 'localWhisper',
      model: 'small-q5_1',
      label: 'Whisper small',
      sizeMb: 181,
    });
    expect(describeSpeechModel('parakeet', 'parakeet-tdt-0.6b-v3-int8').label).toBe('Parakeet');
    expect(describeSpeechModel('localWhisper', 'unknown').label).toBe('unknown');
    expect(describeSpeechModel('deepgram', 'nova')).toEqual(DEFAULT_SPEECH_MODEL);
  });

  test('listens to the events each provider emits', () => {
    expect(speechDownloadEvents('parakeet').complete).toBe('parakeet-model-download-complete');
    expect(speechDownloadEvents('localWhisper').complete).toBe('model-download-complete');
  });

  test('checks the exact model, not any model of the provider', async () => {
    const small = describeSpeechModel('localWhisper', 'small-q5_1');
    models = [{ name: 'large-v3', status: 'Available' }];
    expect(await isSpeechModelReady(small)).toBeFalse();
    models = [{ name: 'small-q5_1', status: 'Available' }];
    expect(await isSpeechModelReady(small)).toBeTrue();
    expect(calls).toContain('whisper_init');
    expect(calls).toContain('whisper_get_available_models');
  });

  test('sees a download of this model in progress', async () => {
    const small = describeSpeechModel('localWhisper', 'small-q5_1');
    models = [{ name: 'large-v3', status: { Downloading: { progress: 10 } } }];
    expect(await isSpeechModelDownloading(small)).toBeFalse();
    models = [{ name: 'small-q5_1', status: { Downloading: { progress: 10 } } }];
    expect(await isSpeechModelDownloading(small)).toBeTrue();
  });

  test('reads the tier model and falls back to Parakeet', async () => {
    expect(await loadTierSpeechModel()).toEqual(DEFAULT_SPEECH_MODEL);
    tier = { active: { speechProvider: 'localWhisper', speechModel: 'large-v3-turbo-q5_0' } };
    expect((await loadTierSpeechModel()).label).toBe('Whisper large-v3-turbo');
  });
});
