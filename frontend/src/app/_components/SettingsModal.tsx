import { useId } from 'react';
import { Check } from 'lucide-react';
import type { ModelConfig } from '@/components/ModelSettingsModal';
import { PreferenceSettings } from '@/components/PreferenceSettings';
import { DeviceSelection } from '@/components/DeviceSelection';
import { TranscriptSettings } from '@/components/TranscriptSettings';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { NativeSelect } from '@/components/ui/select';
import { Field } from '@/components/ui/field';
import { saveDevicePreferences, type DeviceChoice } from '@/lib/devicePreferences';
import { toast } from 'sonner';
import { useConfig } from '@/contexts/ConfigContext';
import { useRecordingState } from '@/contexts/RecordingStateContext';

type modalType = 'modelSettings' | 'deviceSettings' | 'modelSelector' | 'errorAlert' | 'chunkDropWarning';

/**
 * The Home screen's settings dialogs, driven by useModalState.
 * Reads ConfigContext and RecordingStateContext directly.
 */

interface SettingsModalsProps {
  modals: {
    modelSettings: boolean;
    deviceSettings: boolean;
    modelSelector: boolean;
    errorAlert: boolean;
    chunkDropWarning: boolean;
  };
  messages: {
    errorAlert: string;
    chunkDropWarning: string;
    modelSelector: string;
  };
  onClose: (name: modalType) => void;
}

export function SettingsModals({ modals, messages, onClose }: SettingsModalsProps) {
  const {
    modelConfig,
    setModelConfig,
    models,
    modelOptions,
    error,
    selectedDevices,
    setSelectedDevices,
    transcriptModelConfig,
    setTranscriptModelConfig,
    showConfidenceIndicator,
    toggleConfidenceIndicator,
  } = useConfig();

  const { isRecording } = useRecordingState();
  const confidenceId = useId();
  const legacyProviderId = useId();
  const legacyModelId = useId();

  // Device changes are saved like Settings > Recording does, not only kept in memory.
  const changeDevices = async (devices: DeviceChoice) => {
    setSelectedDevices(devices);
    try {
      const saved = await saveDevicePreferences(devices);
      setSelectedDevices({ micDevice: saved.preferred_mic_device, systemDevice: saved.preferred_system_device });
    } catch (error) {
      console.error('Failed to save device preferences:', error);
      toast.error("Couldn't save the devices.", {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const closeOn = (name: modalType) => (open: boolean) => {
    if (!open) onClose(name);
  };

  return (
    <>
      {/* Legacy preferences dialog (no current opener). */}
      <Dialog open={modals.modelSettings} onOpenChange={closeOn('modelSettings')}>
        <DialogContent className="max-w-[560px]" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Preferences</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-8">
            <PreferenceSettings />
            <section className="flex flex-col gap-3">
              <h4 className="text-footnote font-semibold text-ink">Summary model</h4>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Provider" htmlFor={legacyProviderId}>
                  <NativeSelect
                    id={legacyProviderId}
                    value={modelConfig.provider}
                    onChange={(e) => {
                      const provider = e.target.value as ModelConfig['provider'];
                      setModelConfig({ ...modelConfig, provider, model: modelOptions[provider][0] });
                    }}
                  >
                    <option value="builtin-ai">Built-in</option>
                    <option value="claude">Anthropic</option>
                    <option value="groq">Groq</option>
                    <option value="ollama">Ollama</option>
                    <option value="openrouter">OpenRouter</option>
                    <option value="openai">OpenAI</option>
                  </NativeSelect>
                </Field>
                <Field label="Model" htmlFor={legacyModelId}>
                  <NativeSelect
                    id={legacyModelId}
                    value={modelConfig.model}
                    onChange={(e) => setModelConfig((prev: ModelConfig) => ({ ...prev, model: e.target.value }))}
                  >
                    {modelOptions[modelConfig.provider].map((model: string) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              </div>
              {modelConfig.provider === 'ollama' && (
                <div className="flex flex-col gap-2">
                  <h4 className="text-footnote font-semibold text-ink">Ollama models</h4>
                  {error && (
                    <p role="alert" className="text-small text-rec">
                      {error}
                    </p>
                  )}
                  <div className="grouped-list flex max-h-[400px] flex-col overflow-y-auto">
                    {models.map((model) => {
                      const selected = modelConfig.model === model.name;
                      return (
                        <button
                          type="button"
                          key={model.id}
                          aria-pressed={selected}
                          onClick={() => setModelConfig((prev: ModelConfig) => ({ ...prev, model: model.name }))}
                          className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left transition-colors duration-150 ease-out hover:bg-fill"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-body text-ink">{model.name}</span>
                            <span className="block text-small tabular-nums text-muted">
                              {model.size} · Modified {model.modified}
                            </span>
                          </span>
                          {selected ? <Check aria-hidden="true" className="size-4 shrink-0 text-ink" /> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          </div>
          <DialogFooter>
            <Button type="button" onClick={() => onClose('modelSettings')}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Audio devices (opened from the Home device chips). */}
      <Dialog open={modals.deviceSettings} onOpenChange={closeOn('deviceSettings')}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Audio devices</DialogTitle>
          </DialogHeader>
          <DeviceSelection
            selectedDevices={selectedDevices}
            onDeviceChange={(devices) => void changeDevices(devices)}
            disabled={isRecording}
          />
          <DialogFooter>
            {/* No toast: the recorder card already lists the chosen devices. */}
            <Button type="button" onClick={() => onClose('deviceSettings')}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Transcription model picker (also shown when recording needs a model first). */}
      <Dialog open={modals.modelSelector} onOpenChange={closeOn('modelSelector')}>
        <DialogContent className="flex max-h-[90vh] max-w-[560px] flex-col gap-0 p-0" showCloseButton={false}>
          <DialogHeader className="border-b border-border px-6 pb-4 pt-6">
            <DialogTitle>
              {messages.modelSelector ? 'Download a transcription model' : 'Transcription model'}
            </DialogTitle>
            {messages.modelSelector ? <DialogDescription>{messages.modelSelector}</DialogDescription> : null}
          </DialogHeader>

          <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-6 py-5">
            <TranscriptSettings
              transcriptModelConfig={transcriptModelConfig}
              setTranscriptModelConfig={setTranscriptModelConfig}
              onModelSelect={() => onClose('modelSelector')}
            />
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-border px-6 py-4">
            <div className="flex items-center gap-3">
              <Switch
                id={confidenceId}
                checked={showConfidenceIndicator}
                onCheckedChange={toggleConfidenceIndicator}
              />
              <label htmlFor={confidenceId} className="cursor-pointer">
                <span className="block text-body text-ink">Confidence indicators</span>
                <span className="block text-small text-muted">
                  Show how sure the model was about each line of the transcript.
                </span>
              </label>
            </div>
            {messages.modelSelector ? (
              <Button type="button" variant="secondary" onClick={() => onClose('modelSelector')}>
                Cancel
              </Button>
            ) : (
              <Button type="button" onClick={() => onClose('modelSelector')}>
                Done
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Recording stopped because of an error. */}
      <Dialog open={modals.errorAlert} onOpenChange={closeOn('errorAlert')}>
        <DialogContent className="max-w-[440px]" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Recording stopped</DialogTitle>
            <DialogDescription>{messages.errorAlert}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" onClick={() => onClose('errorAlert')}>
              OK
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Transcription falling behind. */}
      <Dialog open={modals.chunkDropWarning} onOpenChange={closeOn('chunkDropWarning')}>
        <DialogContent className="max-w-[440px]" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Transcription is falling behind</DialogTitle>
            <DialogDescription>{messages.chunkDropWarning}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" onClick={() => onClose('chunkDropWarning')}>
              OK
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
