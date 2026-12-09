import { useState, useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { clsx } from 'clsx';
import {
  ModelStatus,
  ParakeetAPI,
  ParakeetDownloadProgressEvent,
  ParakeetModelInfo,
  formatFileSize,
  getModelDisplayInfo,
  getModelDisplayName
} from '../lib/parakeet';
import { SettingsGroup } from '@/components/molecules/settings-section';
import { ModelCard, type ModelCardState } from '@/components/molecules/model-card';
import { ModelListError, ModelListSkeleton, ModelManagerHeader } from '@/components/molecules/model-list';
import { errorText } from '@/components/molecules/error-text';

interface ParakeetModelManagerProps {
  selectedModel?: string;
  onModelSelect?: (modelName: string) => void;
  className?: string;
  autoSave?: boolean;
}

export function ParakeetModelManager({
  selectedModel,
  onModelSelect,
  className = '',
  autoSave = false
}: ParakeetModelManagerProps) {
  const [models, setModels] = useState<ParakeetModelInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [listenersReady, setListenersReady] = useState(false);
  const [downloadingModels, setDownloadingModels] = useState<Set<string>>(new Set());
  const [cancellingModels, setCancellingModels] = useState<Set<string>>(new Set());

  // Refs for stable callbacks
  const onModelSelectRef = useRef(onModelSelect);
  const autoSaveRef = useRef(autoSave);

  useEffect(() => {
    onModelSelectRef.current = onModelSelect;
    autoSaveRef.current = autoSave;
  }, [onModelSelect, autoSave]);

  // Progress throttle map to prevent rapid updates
  const progressThrottleRef = useRef<Map<string, { progress: number; timestamp: number }>>(new Map());
  const latestStatusByModelRef = useRef<Map<string, ModelStatus>>(new Map());
  const clearCancellingModel = (modelName: string) => {
    setCancellingModels(prev => {
      const next = new Set(prev);
      next.delete(modelName);
      return next;
    });
  };

  // Initialize and load models
  useEffect(() => {
    if (initialized || !listenersReady) return;

    const initializeModels = async () => {
      try {
        setLoading(true);
        await ParakeetAPI.init();
        const modelList = await ParakeetAPI.getAvailableModels();
        setModels(modelList.map(model => ({
          ...model,
          status: latestStatusByModelRef.current.get(model.name) ?? model.status
        })));

        setInitialized(true);
      } catch (err) {
        console.error('Failed to initialize Parakeet:', err);
        // The list shows the error in place of the models, so no toast.
        setError(errorText(err, 'No details available.'));
      } finally {
        setLoading(false);
      }
    };

    initializeModels();
  }, [initialized, listenersReady, selectedModel, onModelSelect]);

  // Set up event listeners for download progress
  useEffect(() => {
    let disposed = false;
    let registeredUnlisteners: Array<() => void> = [];

    const setupListeners = async () => {
      console.log('[ParakeetModelManager] Setting up event listeners...');

      const registrations = await Promise.allSettled([
        listen<ParakeetDownloadProgressEvent>(
          'parakeet-model-download-progress',
          (event) => {
            const { modelName, progress, status } = event.payload;
            if (status === 'cancelled') {
              latestStatusByModelRef.current.set(modelName, 'Missing');
              progressThrottleRef.current.delete(modelName);
              clearCancellingModel(modelName);
              setDownloadingModels(prev => {
                const next = new Set(prev);
                next.delete(modelName);
                return next;
              });
              setModels(prevModels =>
                prevModels.map(model =>
                  model.name === modelName
                    ? { ...model, status: 'Missing' as ModelStatus }
                    : model
                )
              );
              toast(`Download of ${getModelDisplayName(modelName)} cancelled.`, {
                duration: 3000
              });
              return;
            }

            const modelStatus: ModelStatus = status === 'completed'
              ? 'Available'
              : { Downloading: { progress } };
            latestStatusByModelRef.current.set(modelName, modelStatus);

            const now = Date.now();
            const throttleData = progressThrottleRef.current.get(modelName);
            const shouldUpdate = !throttleData ||
              now - throttleData.timestamp > 300 ||
              Math.abs(progress - throttleData.progress) >= 5;

            if (shouldUpdate) {
              console.log(`[ParakeetModelManager] Progress update for ${modelName}: ${progress}%`);
              progressThrottleRef.current.set(modelName, { progress, timestamp: now });
              setModels(prevModels =>
                prevModels.map(model =>
                  model.name === modelName
                    ? { ...model, status: modelStatus }
                    : model
                )
              );
            }
          }
        ),
        listen<{ modelName: string }>(
          'parakeet-model-download-complete',
          (event) => {
            const { modelName } = event.payload;
            const displayInfo = getModelDisplayInfo(modelName);
            const displayName = displayInfo?.friendlyName || modelName;
            latestStatusByModelRef.current.set(modelName, 'Available');
            clearCancellingModel(modelName);

            setModels(prevModels =>
              prevModels.map(model =>
                model.name === modelName
                  ? { ...model, status: 'Available' as ModelStatus }
                  : model
              )
            );

            setDownloadingModels(prev => {
              const newSet = new Set(prev);
              newSet.delete(modelName);
              return newSet;
            });

            // Clean up throttle data
            progressThrottleRef.current.delete(modelName);

            toast.success(`${displayName} downloaded.`, {
              duration: 4000
            });

            // Auto-select after download using stable refs
            if (onModelSelectRef.current) {
              onModelSelectRef.current(modelName);
              if (autoSaveRef.current) {
                saveModelSelection(modelName);
              }
            }
          }
        ),
        listen<{ modelName: string; error: string }>(
          'parakeet-model-download-error',
          (event) => {
            const { modelName, error } = event.payload;
            const displayInfo = getModelDisplayInfo(modelName);
            const displayName = displayInfo?.friendlyName || modelName;
            latestStatusByModelRef.current.set(modelName, { Error: error });
            clearCancellingModel(modelName);

            setModels(prevModels =>
              prevModels.map(model =>
                model.name === modelName
                  ? { ...model, status: { Error: error } as ModelStatus }
                  : model
              )
            );

            setDownloadingModels(prev => {
              const newSet = new Set(prev);
              newSet.delete(modelName);
              return newSet;
            });

            // Clean up throttle data
            progressThrottleRef.current.delete(modelName);

            toast.error(`Couldn't download ${displayName}.`, {
              description: error,
              duration: 6000,
              action: {
                label: 'Try again',
                onClick: () => downloadModel(modelName)
              }
            });
          }
        )
      ]);

      const unlisteners = registrations.flatMap(result =>
        result.status === 'fulfilled' ? [result.value] : []
      );
      const failedRegistration = registrations.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      );

      if (disposed || failedRegistration) {
        unlisteners.forEach(unlisten => unlisten());
        if (!disposed && failedRegistration) {
          const message = failedRegistration.reason instanceof Error
            ? failedRegistration.reason.message
            : typeof failedRegistration.reason === 'string'
              ? failedRegistration.reason
              : "Couldn't track the Parakeet download.";
          setError(message);
          setLoading(false);
        }
        return;
      }

      registeredUnlisteners = unlisteners;
      setListenersReady(true);
    };

    setupListeners();

    return () => {
      console.log('[ParakeetModelManager] Cleaning up event listeners...');
      disposed = true;
      registeredUnlisteners.forEach(unlisten => unlisten());
    };
  }, []); // Empty dependency array - listeners use refs for stable callbacks

  const saveModelSelection = async (modelName: string) => {
    try {
      await invoke('api_save_transcript_config', {
        provider: 'parakeet',
        model: modelName,
        apiKey: null
      });
    } catch (error) {
      console.error('Failed to save model selection:', error);
    }
  };

  const cancelDownload = async (modelName: string) => {
    const displayInfo = getModelDisplayInfo(modelName);
    const displayName = displayInfo?.friendlyName || modelName;

    setCancellingModels(prev => new Set([...prev, modelName]));
    try {
      const outcome = await ParakeetAPI.cancelDownload(modelName);
      if (outcome === 'pending') {
        toast(`Cancelling ${displayName}…`, {
          description: 'You can download it again when the cancellation finishes.',
          duration: 4000
        });
      }
    } catch (err) {
      clearCancellingModel(modelName);
      console.error('Failed to cancel download:', err);
      toast.error(`Couldn't cancel the download of ${displayName}.`, {
        description: errorText(err, ''),
        duration: 4000
      });
    }
  };

  const downloadModel = async (modelName: string) => {
    if (downloadingModels.has(modelName) || cancellingModels.has(modelName)) return;
    clearCancellingModel(modelName);

    try {
      setDownloadingModels(prev => new Set([...prev, modelName]));

      setModels(prevModels =>
        prevModels.map(model =>
          model.name === modelName
            ? { ...model, status: { Downloading: { progress: 0 } } as ModelStatus }
            : model
        )
      );

      await ParakeetAPI.downloadModel(modelName);
    } catch (err) {
      console.error('Download failed:', err);
      setDownloadingModels(prev => {
        const newSet = new Set(prev);
        newSet.delete(modelName);
        return newSet;
      });

      const errorMessage = errorText(err, "Couldn't download the model.");
      setModels(prev =>
        prev.map(model =>
          model.name === modelName ? { ...model, status: { Error: errorMessage } } : model
        )
      );
    }
  };

  const selectModel = async (modelName: string) => {
    if (onModelSelect) {
      onModelSelect(modelName);
    }

    if (autoSave) {
      await saveModelSelection(modelName);
    }

    const displayInfo = getModelDisplayInfo(modelName);
    const displayName = displayInfo?.friendlyName || modelName;
    toast.success(`Using ${displayName} for transcription.`, {
      duration: 3000
    });
  };

  const deleteModel = async (modelName: string) => {
    const displayInfo = getModelDisplayInfo(modelName);
    const displayName = displayInfo?.friendlyName || modelName;

    try {
      await ParakeetAPI.deleteCorruptedModel(modelName);

      // Refresh models list
      const modelList = await ParakeetAPI.getAvailableModels();
      setModels(modelList);

      toast.success(`${displayName} deleted.`, {
        duration: 3000
      });

      // If deleted model was selected, clear selection
      if (selectedModel === modelName && onModelSelect) {
        onModelSelect('');
      }
    } catch (err) {
      console.error('Failed to delete model:', err);
      toast.error(`Couldn't delete ${displayName}.`, {
        description: errorText(err, ''),
        duration: 4000
      });
    }
  };

  const openModelsFolder = async () => {
    try {
      await ParakeetAPI.openModelsFolder();
    } catch (err) {
      console.error('Failed to open models folder:', err);
      toast.error("Couldn't open the models folder.", { description: errorText(err, '') || undefined });
    }
  };

  if (loading) {
    return <ModelListSkeleton count={2} className={className} />;
  }

  if (error) {
    return <ModelListError message={error} className={className} />;
  }

  const RECOMMENDED = 'parakeet-tdt-0.6b-v3-int8';
  // The recommended model first, then the rest in backend order.
  const ordered = [
    ...models.filter(m => m.name === RECOMMENDED),
    ...models.filter(m => m.name !== RECOMMENDED),
  ];

  return (
    <div className={clsx('flex flex-col gap-2', className)}>
      <ModelManagerHeader
        status={selectedModel ? <>Using {getModelDisplayName(selectedModel)}.</> : 'No Parakeet model selected.'}
        onOpenFolder={openModelsFolder}
      />
      <SettingsGroup>
        {ordered.map((model) => (
          <ParakeetModelCard
            key={model.name}
            model={model}
            isSelected={selectedModel === model.name}
            isRecommended={model.name === RECOMMENDED}
            isCancelling={cancellingModels.has(model.name)}
            onSelect={() => {
              if (model.status === 'Available') {
                selectModel(model.name);
              }
            }}
            onDownload={() => downloadModel(model.name)}
            onCancel={() => cancelDownload(model.name)}
            onDelete={() => deleteModel(model.name)}
          />
        ))}
      </SettingsGroup>
    </div>
  );
}

function parakeetCardState(status: ModelStatus, isCancelling: boolean): ModelCardState {
  if (isCancelling) return 'cancelling';
  if (typeof status === 'object' && 'Downloading' in status) return 'downloading';
  if (status === 'Available') return 'available';
  if (status === 'Missing') return 'missing';
  if (typeof status === 'object' && 'Corrupted' in status) return 'corrupted';
  return 'error';
}

interface ParakeetModelCardProps {
  model: ParakeetModelInfo;
  isSelected: boolean;
  isRecommended: boolean;
  isCancelling: boolean;
  onSelect: () => void;
  onDownload: () => void;
  onCancel: () => void;
  onDelete: () => void;
}

function ParakeetModelCard({
  model,
  isSelected,
  isRecommended,
  isCancelling,
  onSelect,
  onDownload,
  onCancel,
  onDelete,
}: ParakeetModelCardProps) {
  const displayInfo = getModelDisplayInfo(model.name);
  const displayName = displayInfo?.friendlyName || model.name;
  const state = parakeetCardState(model.status, isCancelling);
  const progress =
    typeof model.status === 'object' && 'Downloading' in model.status ? model.status.Downloading.progress : null;
  const errorMessage =
    typeof model.status === 'object' && 'Error' in model.status
      ? model.status.Error
      : state === 'corrupted'
        ? 'The file is damaged. Delete it or download it again.'
        : undefined;

  return (
    <ModelCard
      name={displayName}
      tagline={displayInfo?.tagline || model.description || ''}
      meta={[formatFileSize(model.size_mb)]}
      badges={model.quantization === 'FP32' ? undefined : 'Int8'}
      state={state}
      selected={isSelected}
      recommended={isRecommended}
      progress={progress}
      progressText={
        progress !== null && model.size_mb
          ? `${formatFileSize(Math.round((model.size_mb * progress) / 100))} of ${formatFileSize(model.size_mb)}`
          : undefined
      }
      errorText={errorMessage}
      onSelect={onSelect}
      onDownload={onDownload}
      onCancel={onCancel}
      onDelete={onDelete}
    />
  );
}
