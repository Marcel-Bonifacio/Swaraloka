import { useEffect, useId, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { NativeSelect } from '@/components/ui/select';
import { SettingsGroup, SettingsRow } from '@/components/molecules/settings-section';
import { SecretInput } from '@/components/molecules/secret-input';
import { ModelManager } from './WhisperModelManager';
import { ParakeetModelManager } from './ParakeetModelManager';

export interface TranscriptModelProps {
  provider: 'localWhisper' | 'parakeet' | 'deepgram' | 'elevenLabs' | 'groq' | 'openai';
  model: string;
  /** Always empty when loaded: keys stay in the system keychain. */
  apiKey?: string | null;
  /** Whether a key is saved for `provider`. */
  hasApiKey?: boolean;
}

export interface TranscriptSettingsProps {
  transcriptModelConfig: TranscriptModelProps;
  setTranscriptModelConfig: (config: TranscriptModelProps) => void;
  onModelSelect?: () => void;
}

type Provider = TranscriptModelProps['provider'];

const LOCAL_PROVIDERS: { value: Provider; label: string }[] = [
  { value: 'parakeet', label: 'Parakeet' },
  { value: 'localWhisper', label: 'Whisper' },
];

// Cloud transcription is not offered in the picker; these are only shown if a saved config uses one.
const CLOUD_PROVIDER_LABELS: Partial<Record<Provider, string>> = {
  deepgram: 'Deepgram',
  elevenLabs: 'ElevenLabs',
  groq: 'Groq',
  openai: 'OpenAI',
};

const CLOUD_MODEL_OPTIONS: Partial<Record<Provider, string[]>> = {
  deepgram: ['nova-2-phonecall'],
  elevenLabs: ['eleven_multilingual_v2'],
  groq: ['llama-3.3-70b-versatile'],
  openai: ['gpt-4o'],
};

const isLocal = (provider: Provider) => provider === 'localWhisper' || provider === 'parakeet';

export function TranscriptSettings({ transcriptModelConfig, setTranscriptModelConfig, onModelSelect }: TranscriptSettingsProps) {
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [isApiKeyLocked, setIsApiKeyLocked] = useState<boolean>(false);
  const [keySaved, setKeySaved] = useState<boolean>(Boolean(transcriptModelConfig.hasApiKey));
  const [uiProvider, setUiProvider] = useState<Provider>(transcriptModelConfig.provider);
  const providerId = useId();
  const modelId = useId();
  const apiKeyId = useId();

  // Follow the saved config (initial load, or a model picked elsewhere).
  useEffect(() => {
    setUiProvider(transcriptModelConfig.provider);
  }, [transcriptModelConfig.provider]);

  useEffect(() => {
    if (isLocal(transcriptModelConfig.provider)) {
      setApiKey(null);
      setKeySaved(false);
    } else {
      setKeySaved(Boolean(transcriptModelConfig.hasApiKey));
    }
  }, [transcriptModelConfig.provider, transcriptModelConfig.hasApiKey]);

  // Saved keys stay in the system keychain; the UI only learns whether one exists.
  const fetchApiKey = async (provider: string) => {
    setApiKey(null);
    try {
      setKeySaved(await invoke<boolean>('api_has_transcript_api_key', { provider }));
    } catch (err) {
      console.error('Error checking for a saved API key:', err);
      setKeySaved(false);
    }
  };

  const requiresApiKey = !isLocal(transcriptModelConfig.provider);

  const handleWhisperModelSelect = (modelName: string) => {
    // Set the provider too, so the model sticks when the user switches back.
    setTranscriptModelConfig({ ...transcriptModelConfig, provider: 'localWhisper', model: modelName });
    onModelSelect?.();
  };

  const handleParakeetModelSelect = (modelName: string) => {
    setTranscriptModelConfig({ ...transcriptModelConfig, provider: 'parakeet', model: modelName });
    onModelSelect?.();
  };

  const providerOptions = isLocal(uiProvider)
    ? LOCAL_PROVIDERS
    : [...LOCAL_PROVIDERS, { value: uiProvider, label: CLOUD_PROVIDER_LABELS[uiProvider] ?? uiProvider }];

  return (
    <div className="flex flex-col gap-6">
      <SettingsGroup>
        <SettingsRow
          label="Engine"
          htmlFor={providerId}
          description={
            uiProvider === 'parakeet'
              ? 'Runs on this computer (recommended).'
              : isLocal(uiProvider)
                ? 'Runs on this computer.'
                : undefined
          }
          control={
            <NativeSelect
              id={providerId}
              value={uiProvider}
              onChange={(event) => {
                const provider = event.target.value as Provider;
                setUiProvider(provider);
                if (!isLocal(provider)) {
                  fetchApiKey(provider);
                }
              }}
              wrapperClassName="w-44"
            >
              {providerOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
          }
        />

        {!isLocal(uiProvider) && (
          <SettingsRow
            label="Model"
            htmlFor={modelId}
            control={
              <NativeSelect
                id={modelId}
                value={transcriptModelConfig.model}
                onChange={(event) =>
                  setTranscriptModelConfig({ ...transcriptModelConfig, provider: uiProvider, model: event.target.value })
                }
                wrapperClassName="w-56"
              >
                {(CLOUD_MODEL_OPTIONS[uiProvider] ?? []).map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </NativeSelect>
            }
          />
        )}

        {requiresApiKey && (
          <SettingsRow
            label="API key"
            htmlFor={apiKeyId}
            control={
              <SecretInput
                id={apiKeyId}
                value={apiKey || ''}
                onChange={setApiKey}
                locked={isApiKeyLocked}
                onLockedChange={setIsApiKeyLocked}
                saved={keySaved}
                placeholder="Paste API key"
                className="w-64"
              />
            }
          />
        )}
      </SettingsGroup>

      {uiProvider === 'localWhisper' && (
        <ModelManager
          selectedModel={transcriptModelConfig.provider === 'localWhisper' ? transcriptModelConfig.model : undefined}
          onModelSelect={handleWhisperModelSelect}
          autoSave={true}
        />
      )}

      {uiProvider === 'parakeet' && (
        <ParakeetModelManager
          selectedModel={transcriptModelConfig.provider === 'parakeet' ? transcriptModelConfig.model : undefined}
          onModelSelect={handleParakeetModelSelect}
          autoSave={true}
        />
      )}
    </div>
  );
}
