import { useEffect, useState, useCallback } from 'react';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { clsx } from 'clsx';
import { X } from 'lucide-react';
import { Progress } from '@/components/ui/progress';
import { getDownloadTotalMb } from '@/lib/onboarding-summary-model';
import type { ParakeetDownloadProgressEvent } from '@/lib/parakeet';
import { describeSpeechModel } from '@/lib/speech-model';

interface DownloadProgress {
  modelName: string;
  displayName: string;
  progress: number;
  downloadedMb: number;
  totalMb: number;
  speedMbps: number;
  status: 'downloading' | 'completed' | 'error' | 'cancelled';
  unitLabel?: string;
  error?: string;
}

// Turn a raw download error into one short sentence for the toast.
function categorizeError(error: string): string {
  const lowerError = error.toLowerCase();

  if (lowerError.includes('network') ||
    lowerError.includes('connection') ||
    lowerError.includes('timeout') ||
    lowerError.includes('failed to start download')) {
    return 'Check your internet connection and try again.';
  }

  if (lowerError.includes('status:') || lowerError.includes('http')) {
    return "The download server isn't responding. Try again later.";
  }

  if (lowerError.includes('disk') ||
    lowerError.includes('write') ||
    lowerError.includes('file')) {
    return "Check that there's enough free disk space.";
  }

  if (lowerError.includes('invalid') || lowerError.includes('validation')) {
    return "The downloaded file didn't pass its check. Try again.";
  }

  // Fallback to original error
  return error;
}

// Toast content for a model download: one plain line with the name and percentage, and a thin bar.
function DownloadToastContent({
  download,
  onDismiss,
}: {
  download: DownloadProgress;
  onDismiss?: () => void;
}) {
  const isComplete = download.status === 'completed';
  const hasError = download.status === 'error';
  const isCancelled = download.status === 'cancelled';
  const isDownloading = !isComplete && !hasError && !isCancelled;
  const unitLabel = download.unitLabel ?? 'MB';
  const percent = Math.round(download.progress);

  const line = hasError
    ? `Couldn't download ${download.displayName}.`
    : isComplete
      ? `${download.displayName} downloaded.`
      : isCancelled
        ? `Download of ${download.displayName} cancelled.`
        : `Downloading ${download.displayName}…`;

  return (
    <div className="relative w-[356px] max-w-full surface-raised rounded-card px-4 py-3 pr-10 text-body text-ink">
      <div role="status" aria-live="polite">
        <div className="flex items-baseline justify-between gap-3">
          <p className={clsx('min-w-0 truncate font-medium', hasError ? 'text-rec' : 'text-ink')}>{line}</p>
          {isDownloading ? <span className="shrink-0 tabular-nums text-muted">{percent}%</span> : null}
        </div>

        {hasError && download.error ? <p className="mt-0.5 text-small text-muted">{download.error}</p> : null}

        {isDownloading ? (
          <>
            <Progress value={download.progress} label={`Downloading ${download.displayName}`} className="mt-2" />
            {download.totalMb > 0 ? (
              <p className="mt-1.5 text-small tabular-nums text-muted">
                {download.downloadedMb.toFixed(1)} of {download.totalMb.toFixed(1)} {unitLabel}
                {download.speedMbps > 0 ? ` · ${download.speedMbps.toFixed(1)} ${unitLabel}/s` : null}
              </p>
            ) : null}
          </>
        ) : null}
      </div>

      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Hide download progress"
          title="Hide"
          className="absolute right-2 top-2.5 inline-flex size-6 items-center justify-center rounded-control text-muted transition-colors duration-150 ease-out hover:bg-fill hover:text-ink"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

// Hook to manage download progress toasts
export function useDownloadProgressToast() {
  const [downloads, setDownloads] = useState<Map<string, DownloadProgress>>(new Map());
  const [dismissedModels, setDismissedModels] = useState<Set<string>>(new Set());

  const updateDownload = useCallback((modelName: string, data: Partial<DownloadProgress>) => {
    setDownloads((prev) => {
      const updated = new Map(prev);
      const existing = updated.get(modelName) || {
        modelName,
        displayName: modelName,
        progress: 0,
        downloadedMb: 0,
        totalMb: 0,
        speedMbps: 0,
        status: 'downloading' as const,
      };

      updated.set(modelName, { ...existing, ...data });
      return updated;
    });
  }, []);

  const cleanupDownload = useCallback((modelName: string, delay: number = 4000) => {
    // Remove download from map after delay (allows toast to show and auto-dismiss)
    setTimeout(() => {
      setDownloads((prev) => {
        const updated = new Map(prev);
        updated.delete(modelName);
        return updated;
      });
    }, delay);
  }, []);

  const showDownloadToast = useCallback((download: DownloadProgress) => {
    const toastId = `download-${download.modelName}`;

    // Determine duration based on status
    const getDuration = () => {
      switch (download.status) {
        case 'completed': return 3000;      // 3 seconds
        case 'cancelled': return 5000;      // 5 seconds
        case 'error': return 10000;         // 10 seconds
        case 'downloading': return Infinity; // Manual dismiss only
      }
    };

    // Dismiss handler
    const dismissToast = () => {
      toast.dismiss(toastId);
      setDismissedModels(prev => {
        const next = new Set(prev);
        next.add(download.modelName);
        return next;
      });
    };

    toast.custom(
      () => (
        <DownloadToastContent
          download={download}
          onDismiss={dismissToast}
        />
      ),
      {
        position: 'bottom-right',
        id: toastId,
        duration: getDuration(),
      }
    );
  }, []);

  // Effect to handle toast visibility based on dismissed state
  useEffect(() => {
    downloads.forEach((download) => {
      // If model was dismissed and is still downloading, don't show it
      if (dismissedModels.has(download.modelName) && download.status === 'downloading') {
        return;
      }

      // If status changed to completed or error, we might want to show it even if dismissed previously
      // (Optional: remove from dismissed set if you want to force show completion)
      if (download.status === 'completed' || download.status === 'error') {
        if (dismissedModels.has(download.modelName)) {
          // Remove from dismissed so we can show the completion/error toast
          setDismissedModels(prev => {
            const next = new Set(prev);
            next.delete(download.modelName);
            return next;
          });
        }
      }

      showDownloadToast(download);
    });
  }, [downloads, dismissedModels, showDownloadToast]);

  // Listen to Parakeet download events
  useEffect(() => {
    const unlistenProgress = listen<ParakeetDownloadProgressEvent>(
      'parakeet-model-download-progress',
      (event) => {
        const { modelName, progress, downloaded_mb, total_mb, speed_mbps, status } = event.payload;
        const downloadData: DownloadProgress = {
          modelName,
          displayName: 'Parakeet model',
          progress,
          downloadedMb: downloaded_mb ?? 0,
          totalMb: total_mb ?? 670,
          speedMbps: speed_mbps ?? 0,
          status: status === 'cancelled'
            ? 'cancelled'
            : status === 'completed'
              ? 'completed'
              : 'downloading',
        };

        updateDownload(modelName, downloadData);
        if (downloadData.status === 'cancelled') {
          cleanupDownload(modelName, 6000);
        }
      }
    );

    const unlistenComplete = listen<{ modelName: string }>(
      'parakeet-model-download-complete',
      (event) => {
        const { modelName } = event.payload;
        const downloadData: DownloadProgress = {
          modelName,
          displayName: 'Parakeet model',
          progress: 100,
          downloadedMb: 670,
          totalMb: 670,
          speedMbps: 0,
          status: 'completed',
        };
        updateDownload(modelName, downloadData);
        // Clean up after 4 seconds (completion toast duration is 3s + 1s buffer)
        cleanupDownload(modelName, 4000);
      }
    );

    const unlistenError = listen<{ modelName: string; error: string }>(
      'parakeet-model-download-error',
      (event) => {
        const { modelName, error } = event.payload;
        const downloadData: DownloadProgress = {
          modelName,
          displayName: 'Parakeet model',
          progress: 0,
          downloadedMb: 0,
          totalMb: 670,
          speedMbps: 0,
          status: 'error',
          error: categorizeError(error),
        };
        updateDownload(modelName, downloadData);
        // Clean up after 11 seconds (error toast duration is 10s + 1s buffer)
        cleanupDownload(modelName, 11000);
      }
    );

    return () => {
      unlistenProgress.then((fn) => fn());
      unlistenComplete.then((fn) => fn());
      unlistenError.then((fn) => fn());
    };
  }, [updateDownload, cleanupDownload]);

  // Listen to Whisper download events (percentage only; size comes from the known catalog)
  useEffect(() => {
    const toastFor = (modelName: string, progress: number, status: DownloadProgress['status'], error?: string) => {
      const { label, sizeMb } = describeSpeechModel('localWhisper', modelName);
      return {
        modelName,
        displayName: label.startsWith('Whisper') ? label : `Whisper ${label}`,
        progress,
        downloadedMb: Math.round((sizeMb * progress) / 100),
        totalMb: sizeMb,
        speedMbps: 0,
        status,
        error,
      } satisfies DownloadProgress;
    };

    const unlistenProgress = listen<{ modelName: string; progress: number }>(
      'model-download-progress',
      (event) => {
        const { modelName, progress } = event.payload;
        updateDownload(modelName, toastFor(modelName, progress, 'downloading'));
      }
    );
    const unlistenComplete = listen<{ modelName: string }>('model-download-complete', (event) => {
      const { modelName } = event.payload;
      updateDownload(modelName, toastFor(modelName, 100, 'completed'));
      cleanupDownload(modelName, 4000);
    });
    const unlistenError = listen<{ modelName: string; error: string }>('model-download-error', (event) => {
      const { modelName, error } = event.payload;
      if (/already in progress/i.test(error ?? '')) return;
      updateDownload(modelName, toastFor(modelName, 0, 'error', categorizeError(error) || undefined));
      cleanupDownload(modelName, 11000);
    });

    return () => {
      unlistenProgress.then((fn) => fn());
      unlistenComplete.then((fn) => fn());
      unlistenError.then((fn) => fn());
    };
  }, [updateDownload, cleanupDownload]);

  // Listen to built-in summary model download events
  useEffect(() => {
    const unlisten = listen<{
      model: string;
      progress: number;
      downloaded_mb?: number;
      total_mb?: number;
      speed_mbps?: number;
      status: string;
      error?: string;
    }>('builtin-ai-download-progress', (event) => {
      const { model, progress, downloaded_mb, total_mb, speed_mbps, status, error } = event.payload;
      // A second request for a model that is already downloading is rejected; the first download
      // keeps running and reports its own progress, so this is not a failure to show.
      if (status === 'error' && /already in progress/i.test(error ?? '')) return;

      const downloadData: DownloadProgress = {
        modelName: model,
        displayName: model,
        progress: progress ?? 0,
        downloadedMb: downloaded_mb ?? 0,
        totalMb: getDownloadTotalMb(total_mb, model),
        speedMbps: speed_mbps ?? 0,
        unitLabel: 'MB',
        status: status === 'completed' || progress >= 100
          ? 'completed'
          : status === 'cancelled'
            ? 'cancelled'
            : status === 'error'
              ? 'error'
              : 'downloading',
        error: status === 'error' ? categorizeError(error || '') || undefined : undefined,
      };

      updateDownload(model, downloadData);

      // Clean up finished downloads after delay to prevent endless toasts
      if (downloadData.status === 'completed') {
        cleanupDownload(model, 4000);  // 3s toast + 1s buffer
      } else if (downloadData.status === 'error') {
        cleanupDownload(model, 11000); // 10s toast + 1s buffer
      } else if (downloadData.status === 'cancelled') {
        cleanupDownload(model, 6000);  // 5s toast + 1s buffer
      }
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, [updateDownload, cleanupDownload]);

  return { downloads };
}

// Component to initialize download toast listeners at app level
export function DownloadProgressToastProvider() {
  useDownloadProgressToast();
  return null;
}
