import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { clsx } from 'clsx';
import { toast } from 'sonner';
import { EmptyState } from '@/components/ui/empty-state';
import { ModelCard, type ModelCardState } from '@/components/molecules/model-card';
import { ModelListSkeleton } from '@/components/molecules/model-list';
import { SettingsGroup } from '@/components/molecules/settings-section';
import { formatSummaryModelSizeLabelFromMb } from '@/lib/onboarding-summary-model';

interface ModelInfo {
  name: string;
  display_name: string;
  status: {
    type: 'not_downloaded' | 'downloading' | 'available' | 'corrupted' | 'error';
    progress?: number;
  };
  size_mb: number;
  context_size: number;
  description: string;
  gguf_file: string;
}

interface DownloadProgressInfo {
  downloadedMb: number;
  totalMb: number;
  speedMbps: number;
}

// Short descriptions for the list rows. Models not listed here use the description from the app.
const TAGLINES: Record<string, string> = {
  'qwen3.5:2b': 'Balanced speed and quality',
  'qwen3.5:4b': 'Higher quality, slower',
  'gemma4:e4b': 'Detailed, needs about 6 GB of memory',
  'gemma4:e2b': 'Smaller Gemma 4, needs about 4 GB of memory',
  'gemma3:4b': 'Balanced, needs about 3.5 GB of memory',
  'gemma3:1b': 'Fastest, needs about 1 GB of memory',
};

// The app rejects a second download of a model that is already downloading.
// That is not a failure: the first download keeps going.
const isAlreadyDownloadingError = (message: unknown) =>
  /already in progress/i.test(String(message ?? ''));

interface BuiltInModelManagerProps {
  selectedModel: string;
  onModelSelect: (model: string) => void;
  layout?: 'inline' | 'dialog';
}

export function BuiltInModelManager({
  selectedModel,
  onModelSelect,
  layout = 'inline',
}: BuiltInModelManagerProps) {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [hasFetched, setHasFetched] = useState<boolean>(false);
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({});
  const [downloadProgressInfo, setDownloadProgressInfo] = useState<Record<string, DownloadProgressInfo>>({});
  const [downloadingModels, setDownloadingModels] = useState<Set<string>>(new Set());

  const fetchModels = async () => {
    try {
      setIsLoading(true);
      const data = (await invoke('builtin_ai_list_models')) as ModelInfo[];
      setModels(data);

      // Auto-select first available model if none selected
      if (data.length > 0 && !selectedModel) {
        const firstAvailable = data.find((m) => m.status.type === 'available');
        if (firstAvailable) {
          onModelSelect(firstAvailable.name);
        }
      }
    } catch (error) {
      console.error('Failed to fetch built-in AI models:', error);
      toast.error("Couldn't load the summary models.");
    } finally {
      setIsLoading(false);
      setHasFetched(true);
    }
  };

  useEffect(() => {
    fetchModels();
  }, []);

  // Listen for download progress events
  useEffect(() => {
    let unlisten: (() => void) | undefined;

    const setupListener = async () => {
      unlisten = await listen('builtin-ai-download-progress', (event: any) => {
        const { model, progress, downloaded_mb, total_mb, speed_mbps, status, error } = event.payload;

        // A duplicate download request for a model that is already downloading:
        // keep showing the running download.
        if (status === 'error' && isAlreadyDownloadingError(error)) {
          return;
        }

        // Update percentage progress
        setDownloadProgress((prev) => ({
          ...prev,
          [model]: progress,
        }));

        // Update detailed progress info (MB, speed)
        setDownloadProgressInfo((prev) => ({
          ...prev,
          [model]: {
            downloadedMb: downloaded_mb ?? 0,
            totalMb: total_mb ?? 0,
            speedMbps: speed_mbps ?? 0,
          },
        }));

        // Handle downloading status - restore downloadingModels state on modal reopen
        if (status === 'downloading') {
          setDownloadingModels((prev) => {
            if (!prev.has(model)) {
              const newSet = new Set(prev);
              newSet.add(model);
              return newSet;
            }
            return prev;
          });
        }

        // Handle completed status
        if (status === 'completed') {
          setDownloadingModels((prev) => {
            const newSet = new Set(prev);
            newSet.delete(model);
            return newSet;
          });
          // Clean up progress state
          setDownloadProgress((prev) => {
            const { [model]: _, ...rest } = prev;
            return rest;
          });
          setDownloadProgressInfo((prev) => {
            const { [model]: _, ...rest } = prev;
            return rest;
          });
          // Refresh models list. The download toast (DownloadProgressToast) reports completion.
          fetchModels();
        }

        // Handle cancelled status
        if (status === 'cancelled') {
          setDownloadingModels((prev) => {
            const newSet = new Set(prev);
            newSet.delete(model);
            return newSet;
          });
          // Clean up progress state
          setDownloadProgress((prev) => {
            const { [model]: _, ...rest } = prev;
            return rest;
          });
          setDownloadProgressInfo((prev) => {
            const { [model]: _, ...rest } = prev;
            return rest;
          });
          // Refresh models list
          fetchModels();
        }

        // Handle error status
        if (status === 'error') {
          setDownloadingModels((prev) => {
            const newSet = new Set(prev);
            newSet.delete(model);
            return newSet;
          });
          // Clean up progress state
          setDownloadProgress((prev) => {
            const { [model]: _, ...rest } = prev;
            return rest;
          });
          setDownloadProgressInfo((prev) => {
            const { [model]: _, ...rest } = prev;
            return rest;
          });

          // Update model status to error locally instead of fetching from backend
          // Backend doesn't persist error status, so fetchModels() would return not_downloaded
          setModels((prevModels) =>
            prevModels.map((m) =>
              m.name === model
                ? {
                    ...m,
                    status: {
                      type: 'error',
                      progress: 0,
                    } as any,
                  }
                : m
            )
          );

          // Don't show error toast here - DownloadProgressToast already handles it
          // Don't call fetchModels() - it would overwrite error status with not_downloaded
        }
      });
    };

    setupListener();

    return () => {
      if (unlisten) {
        unlisten();
      }
    };
  }, []);

  const downloadModel = async (modelName: string) => {
    try {
      // Optimistically add to downloadingModels for immediate UI feedback
      setDownloadingModels((prev) => new Set([...prev, modelName]));

      await invoke('builtin_ai_download_model', { modelName });
    } catch (error) {
      console.error('Failed to download model:', error);

      // Check if this is a cancellation error (starts with "CANCELLED:")
      const errorMsg = String(error);
      if (errorMsg.startsWith('CANCELLED:')) {
        // Cancel handler already removed from downloadingModels
        // Don't show error toast for cancellations - cancel function already shows info toast
        return;
      }

      // Already downloading (for example started during onboarding): keep showing progress.
      if (isAlreadyDownloadingError(errorMsg)) {
        return;
      }

      // For real errors, show toast and remove from downloading
      toast.error(`Couldn't download ${modelName}.`);

      setDownloadingModels((prev) => {
        const newSet = new Set(prev);
        newSet.delete(modelName);
        return newSet;
      });

      // Refresh model list to get updated Error status from backend
      fetchModels();
    }
  };

  const cancelDownload = async (modelName: string) => {
    try {
      await invoke('builtin_ai_cancel_download', { modelName });
      toast(`Download of ${modelName} cancelled.`);
      setDownloadingModels((prev) => {
        const newSet = new Set(prev);
        newSet.delete(modelName);
        return newSet;
      });
    } catch (error) {
      console.error('Failed to cancel download:', error);
    }
  };

  const deleteModel = async (modelName: string) => {
    try {
      await invoke('builtin_ai_delete_model', { modelName });
      toast.success(`${modelName} deleted.`);
      fetchModels();
    } catch (error) {
      console.error('Failed to delete model:', error);
      toast.error(`Couldn't delete ${modelName}.`);
    }
  };

  // Keep showing the list (not the spinner) while downloads are in progress.
  if (isLoading && downloadingModels.size === 0) {
    return <ModelListSkeleton />;
  }

  // Only show the empty state after the fetch has completed.
  if (hasFetched && models.length === 0) {
    return (
      <EmptyState
        title="No summary models"
        description="No built-in summary models are available."
      />
    );
  }

  return (
    <SettingsGroup className={clsx(layout === 'dialog' && 'max-h-[50vh] overflow-y-auto')}>
        {models.map((model) => {
          const progress = downloadProgress[model.name];
          const progressInfo = downloadProgressInfo[model.name];
          const statusType = model.status.type;
          // The download may have started elsewhere (for example during onboarding)
          // before any progress event reached this view.
          const modelIsDownloading = downloadingModels.has(model.name) || statusType === 'downloading';
          const state: ModelCardState = modelIsDownloading
            ? 'downloading'
            : statusType === 'available'
              ? 'available'
              : statusType === 'corrupted'
                ? 'corrupted'
                : statusType === 'error'
                  ? 'error'
                  : 'missing';
          const isSelected = selectedModel === model.name;
          const statusError = (model.status as { Error?: string }).Error;

          return (
            <ModelCard
              key={model.name}
              name={model.display_name || model.name}
              tagline={TAGLINES[model.name] ?? (model.description || undefined)}
              meta={[formatSummaryModelSizeLabelFromMb(model.size_mb)]}
              state={state}
              selected={isSelected}
              progress={modelIsDownloading ? (progress ?? model.status.progress ?? null) : null}
              progressText={
                progressInfo?.totalMb > 0 ? (
                  <>
                    {progressInfo.downloadedMb.toFixed(1)} of {progressInfo.totalMb.toFixed(1)} MB
                    {progressInfo.speedMbps > 0 ? ` · ${progressInfo.speedMbps.toFixed(1)} MB/s` : null}
                  </>
                ) : (
                  formatSummaryModelSizeLabelFromMb(model.size_mb)
                )
              }
              errorText={
                statusType === 'corrupted'
                  ? 'The file is damaged. Delete it or download it again.'
                  : statusError || "Couldn't download the model."
              }
              selectLabel="Use"
              redownloadLabel="Download again"
              canDeleteAvailable={!isSelected}
              onSelect={() => {
                if (statusType === 'available' && !modelIsDownloading) onModelSelect(model.name);
              }}
              onDownload={() => downloadModel(model.name)}
              onCancel={() => cancelDownload(model.name)}
              onDelete={() => deleteModel(model.name)}
            />
          );
        })}
    </SettingsGroup>
  );
}
