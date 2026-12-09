import { invoke } from '@tauri-apps/api/core';
import { getProviderCommands, hasDownloadingModel } from './transcription-model-readiness';

export type LocalSpeechProvider = 'parakeet' | 'localWhisper';

export interface SpeechModel {
  provider: LocalSpeechProvider;
  model: string;
  /** Name shown to people, e.g. "Whisper small". */
  label: string;
  /** Approximate download size in MB. */
  sizeMb: number;
}

export const DEFAULT_SPEECH_MODEL: SpeechModel = {
  provider: 'parakeet',
  model: 'parakeet-tdt-0.6b-v3-int8',
  label: 'Parakeet',
  sizeMb: 670,
};

const KNOWN_MODELS: Record<string, { label: string; sizeMb: number }> = {
  'parakeet-tdt-0.6b-v3-int8': { label: 'Parakeet', sizeMb: 670 },
  'small-q5_1': { label: 'Whisper small', sizeMb: 181 },
  'large-v3-turbo-q5_0': { label: 'Whisper large-v3-turbo', sizeMb: 547 },
};

/** Describe a local speech model by provider and model id. */
export function describeSpeechModel(provider: string, model: string): SpeechModel {
  if (provider !== 'parakeet' && provider !== 'localWhisper') return DEFAULT_SPEECH_MODEL;
  const known = KNOWN_MODELS[model];
  return {
    provider,
    model,
    label: known?.label ?? model,
    sizeMb: known?.sizeMb ?? 0,
  };
}

/** Native events for a provider's model downloads. */
export function speechDownloadEvents(provider: LocalSpeechProvider) {
  return provider === 'parakeet'
    ? {
        progress: 'parakeet-model-download-progress',
        complete: 'parakeet-model-download-complete',
        error: 'parakeet-model-download-error',
      }
    : {
        progress: 'model-download-progress',
        complete: 'model-download-complete',
        error: 'model-download-error',
      };
}

export function downloadSpeechModel(choice: SpeechModel): Promise<unknown> {
  return choice.provider === 'parakeet'
    ? invoke('parakeet_download_model', { modelName: choice.model })
    : invoke('whisper_download_model', { modelName: choice.model });
}

/** Parakeet can resume a failed download; Whisper starts it again. */
export function retrySpeechModelDownload(choice: SpeechModel): Promise<unknown> {
  return choice.provider === 'parakeet'
    ? invoke('parakeet_retry_download', { modelName: choice.model })
    : invoke('whisper_download_model', { modelName: choice.model });
}

interface ListedModel {
  name: string;
  status?: unknown;
}

async function listModels(provider: LocalSpeechProvider): Promise<ListedModel[]> {
  const commands = getProviderCommands(provider)!;
  await invoke(commands.initialize);
  return invoke<ListedModel[]>(commands.getAvailableModels);
}

/** True when this exact model is on disk and ready. */
export async function isSpeechModelReady(choice: SpeechModel): Promise<boolean> {
  const models = await listModels(choice.provider);
  return models.some((m) => m.name === choice.model && m.status === 'Available');
}

/** True when this model is downloading in the native layer right now. */
export async function isSpeechModelDownloading(choice: SpeechModel): Promise<boolean> {
  const models = await listModels(choice.provider);
  return hasDownloadingModel(models.filter((m) => m.name === choice.model));
}

/** The speech model for the active memory tier, or Parakeet if it cannot be read. */
export async function loadTierSpeechModel(): Promise<SpeechModel> {
  try {
    const status = await invoke<{ active: { speechProvider: string; speechModel: string } }>(
      'get_memory_tier',
    );
    return describeSpeechModel(status.active.speechProvider, status.active.speechModel);
  } catch (error) {
    console.warn('[speech-model] Could not read the memory tier; using Parakeet:', error);
    return DEFAULT_SPEECH_MODEL;
  }
}
