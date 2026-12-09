import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { SettingsRow, SettingsSection } from '@/components/molecules/settings-section';
import { useConfig } from '@/contexts/ConfigContext';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { getSummaryModelSizeMb } from '@/lib/onboarding-summary-model';
import {
  describeSpeechModel,
  downloadSpeechModel,
  isSpeechModelReady,
  type SpeechModel,
} from '@/lib/speech-model';
import {
  TIER_DESCRIPTIONS,
  TIER_LABELS,
  ramLabel,
  tierBudgetLabel,
  tierModelOffer,
  type MemoryTier,
  type MemoryTierStatus,
} from '@/lib/memory-tier';

type Choice = MemoryTier | 'auto';

const SUMMARY_MODEL_LABELS: Record<string, string> = {
  'qwen3.5:2b': 'Qwen 3.5 2B',
  'qwen3.5:4b': 'Qwen 3.5 4B',
  'gemma3:1b': 'Gemma 3 1B',
  'gemma3:4b': 'Gemma 3 4B',
  'gemma4:e2b': 'Gemma 4 E2B',
  'gemma4:e4b': 'Gemma 4 E4B',
};
const summaryLabel = (model: string) => SUMMARY_MODEL_LABELS[model] ?? model;

/** Memory tier choice, in Settings > General. */
export function MemorySettings() {
  const { transcriptModelConfig, setTranscriptModelConfig, modelConfig, isModelConfigLoading } = useConfig();
  const { isRecording } = useRecordingState();
  const [status, setStatus] = useState<MemoryTierStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    invoke<MemoryTierStatus>('get_memory_tier')
      .then(setStatus)
      .catch((error) => console.error('Failed to load the memory tier:', error));
  }, []);

  const choose = useCallback(async (choice: Choice) => {
    setSaving(true);
    try {
      const next = await invoke<MemoryTierStatus>('set_memory_tier', {
        tier: choice === 'auto' ? null : choice,
      });
      setStatus(next);
    } catch (error) {
      console.error('Failed to save the memory tier:', error);
      toast.error("Couldn't save the memory setting.");
    } finally {
      setSaving(false);
    }
  }, []);

  if (!status) return null;

  const active = status.active;
  const offer = isModelConfigLoading
    ? { speech: false, summary: false }
    : tierModelOffer(active, transcriptModelConfig, modelConfig);
  const speech = describeSpeechModel(active.speechProvider, active.speechModel);

  const switchSpeechModel = async (choice: SpeechModel) => {
    if (!(await isSpeechModelReady(choice))) {
      await downloadSpeechModel(choice);
      // A cancelled download also resolves, so check that the model arrived.
      if (!(await isSpeechModelReady(choice))) throw new Error(`${choice.label} did not finish downloading`);
    }
    await invoke('api_save_transcript_config', {
      provider: choice.provider,
      model: choice.model,
      apiKey: null,
    });
    setTranscriptModelConfig({ provider: choice.provider, model: choice.model, apiKey: null });
  };

  const switchSummaryModel = async (model: string) => {
    const ready = await invoke<boolean>('builtin_ai_is_model_ready', { modelName: model, refresh: true });
    if (!ready) {
      await invoke('builtin_ai_download_model', { modelName: model });
      if (!(await invoke<boolean>('builtin_ai_is_model_ready', { modelName: model, refresh: true }))) {
        throw new Error(`${model} did not finish downloading`);
      }
    }
    const config = { ...modelConfig, provider: 'builtin-ai' as const, model };
    await invoke('api_save_model_config', {
      provider: config.provider,
      model: config.model,
      whisperModel: config.whisperModel,
      apiKey: config.apiKey ?? null,
      ollamaEndpoint: config.ollamaEndpoint ?? null,
    });
    await emit('model-config-updated', config);
  };

  // Each model is switched only once it is on disk, so recording never points
  // at a model that is still downloading. Download progress shows in a toast.
  const switchModels = async () => {
    setSwitching(true);
    const jobs: Promise<void>[] = [];
    if (offer.speech) jobs.push(switchSpeechModel(speech));
    if (offer.summary) jobs.push(switchSummaryModel(active.summaryModel));
    const results = await Promise.allSettled(jobs);
    setSwitching(false);
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length) {
      failed.forEach((r) => console.error('Failed to switch models:', (r as PromiseRejectedResult).reason));
      toast.error("Couldn't switch every model.", { description: 'Check your internet connection and try again.' });
    } else {
      toast.success(`Now using the ${TIER_LABELS[active.tier]} models.`);
    }
  };

  const offeredModels = [
    offer.speech ? `${speech.label} for transcription` : null,
    offer.summary ? `${summaryLabel(active.summaryModel)} for summaries` : null,
  ].filter(Boolean);
  const downloadMb =
    (offer.speech ? speech.sizeMb : 0) + (offer.summary ? getSummaryModelSizeMb(active.summaryModel) : 0);

  const current: Choice = status.chosen ?? 'auto';
  const explanation =
    status.chosen === null
      ? `This computer has ${ramLabel(status.totalRamGb)} of memory, so Swaraloka uses ${TIER_LABELS[active.tier]} (${tierBudgetLabel(active.ceilingMb)}).`
      : `Swaraloka uses ${tierBudgetLabel(active.ceilingMb)} of memory. ${TIER_DESCRIPTIONS[active.tier]}`;

  return (
    <SettingsSection
      title="Memory"
      description="How much memory Swaraloka may use while recording and summarizing."
    >
      <SettingsRow label="Memory use" description={explanation}>
        <div className="pt-3">
          <Segmented<Choice>
            aria-label="Memory use"
            value={current}
            onChange={choose}
            disabled={saving}
            fullWidth
            options={[
              { value: 'auto', label: 'Automatic' },
              ...status.tiers.map((t) => ({
                value: t.tier,
                label: TIER_LABELS[t.tier],
                title: `${tierBudgetLabel(t.ceilingMb)}. ${TIER_DESCRIPTIONS[t.tier]}`,
              })),
            ]}
          />
        </div>
      </SettingsRow>
      {offeredModels.length > 0 && (
        <SettingsRow
          label={`Use the ${TIER_LABELS[active.tier]} models`}
          description={
            isRecording
              ? 'Available after the recording stops.'
              : `${offeredModels.join(' and ')}.${downloadMb ? ` Downloads up to ${downloadMb} MB.` : ''}`
          }
          control={
            <Button
              variant="secondary"
              size="sm"
              onClick={switchModels}
              disabled={switching || isRecording}
              aria-busy={switching || undefined}
            >
              {switching ? 'Switching…' : 'Switch'}
            </Button>
          }
        />
      )}
    </SettingsSection>
  );
}
