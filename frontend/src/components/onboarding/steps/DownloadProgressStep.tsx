import { useEffect, useState, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { SettingsGroup } from '@/components/molecules/settings-section';
import { OnboardingContainer } from '../OnboardingContainer';
import { OnboardingReady, useOnboardingFinish } from '../OnboardingFinish';
import { isMacPlatform } from '../platform';
import { useOnboarding } from '@/contexts/OnboardingContext';
import { toast } from 'sonner';
import { getSummaryModelSizeLabel, getSummaryModelSizeMb } from '@/lib/onboarding-summary-model';
import type { ParakeetDownloadProgressEvent } from '@/lib/parakeet';
import { isSpeechModelReady, speechDownloadEvents } from '@/lib/speech-model';

// The native side rejects a second request for a model that is already downloading. That is
// not a failure: the first download keeps running and keeps sending its own progress.
const isAlreadyDownloading = (error: unknown) =>
  String(error ?? '').includes('Download already in progress');

type DownloadStatus = 'waiting' | 'downloading' | 'completed' | 'cancelled' | 'error';

interface DownloadState {
  status: DownloadStatus;
  progress: number;
  downloadedMb: number;
  totalMb: number;
  speedMbps: number;
  error?: string;
}

export function DownloadProgressStep() {
  const {
    goNext,
    selectedSummaryModel,
    recommendedSummaryModel,
    speechModel,
    speechModelDownloaded,
    speechModelProgressInfo,
    setSpeechModelDownloaded,
    summaryModelDownloaded,
    setSummaryModelDownloaded,
    startBackgroundDownloads,
    retrySpeechModelDownload,
  } = useOnboarding();
  const { finish } = useOnboardingFinish();

  const isMac = isMacPlatform();

  // Start from the last progress the context saw, so coming back to this step mid-download
  // shows where the download is rather than 0%.
  const [speechState, setSpeechState] = useState<DownloadState>({
    status: speechModelDownloaded ? 'completed' : 'waiting',
    progress: speechModelDownloaded ? 100 : speechModelProgressInfo.percent,
    downloadedMb: speechModelProgressInfo.downloadedMb,
    totalMb: speechModelProgressInfo.totalMb || speechModel.sizeMb,
    speedMbps: speechModelProgressInfo.speedMbps,
  });

  const [summaryState, setSummaryState] = useState<DownloadState>({
    status: summaryModelDownloaded ? 'completed' : 'waiting',
    progress: summaryModelDownloaded ? 100 : 0,
    downloadedMb: 0,
    totalMb: 0,
    speedMbps: 0,
  });

  const [isCompleting, setIsCompleting] = useState(false);
  // Presentation only (non-macOS): "Continue" shows the done screen; its button finishes.
  const [showReady, setShowReady] = useState(false);
  const speechDownloadStartedRef = useRef(false);
  const summaryDownloadStartedRef = useRef(false);
  const retryingRef = useRef(false);
  const retryingSummaryRef = useRef(false);

  // Retry download handler
  const handleRetryDownload = async () => {
    // Prevent multiple simultaneous retries
    if (retryingRef.current) {
      console.log('[DownloadProgressStep] Retry already in progress, ignoring');
      return;
    }

    console.log('[DownloadProgressStep] Retrying speech model download');
    retryingRef.current = true;

    // Reset error state
    setSpeechState((prev) => ({
      ...prev,
      status: 'waiting',
      error: undefined,
      progress: 0,
      downloadedMb: 0,
      speedMbps: 0,
    }));

    try {
      // Through the context, so a download it already has running is not requested twice.
      await retrySpeechModelDownload();
      // Progress events will update state
    } catch (error) {
      console.error('[DownloadProgressStep] Retry failed:', error);
      setSpeechState((prev) => ({
        ...prev,
        status: 'error',
        error: error instanceof Error ? error.message : String(error || "Couldn't restart the download."),
      }));

      toast.error("Couldn't restart the download.", {
        description: 'Check your internet connection and try again.',
      });
    } finally {
      // Allow retry again after 2 seconds
      setTimeout(() => {
        retryingRef.current = false;
      }, 2000);
    }
  };

  // Retry summary download handler
  const handleRetrySummaryDownload = async () => {
    // Prevent multiple simultaneous retries
    if (retryingSummaryRef.current) {
      console.log('[DownloadProgressStep] Summary retry already in progress, ignoring');
      return;
    }

    console.log('[DownloadProgressStep] Retrying summary model download');
    retryingSummaryRef.current = true;

    // Reset error state
    setSummaryState((prev) => ({
      ...prev,
      status: 'downloading',
      error: undefined,
      progress: 0,
      downloadedMb: 0,
      totalMb: getSummaryModelSizeMb(selectedSummaryModel || recommendedSummaryModel),
      speedMbps: 0,
    }));

    try {
      // Call download command directly (no retry command exists for built-in AI)
      const modelName = selectedSummaryModel;
      if (!modelName) {
        throw new Error("The summary model hasn't been chosen yet. Try again in a moment.");
      }
      await invoke('builtin_ai_download_model', { modelName });
    } catch (error) {
      console.error('[DownloadProgressStep] Summary retry failed:', error);
      setSummaryState((prev) => ({
        ...prev,
        status: 'error',
        error: error instanceof Error ? error.message : String(error || "Couldn't restart the download."),
      }));

      toast.error("Couldn't restart the summary model download.", {
        description: 'Check your internet connection and try again.',
      });
    } finally {
      // Allow retry again after 2 seconds
      setTimeout(() => {
        retryingSummaryRef.current = false;
      }, 2000);
    }
  };

  // Start the required transcription model immediately; summary readiness must not block it.
  useEffect(() => {
    if (speechDownloadStartedRef.current) return;
    speechDownloadStartedRef.current = true;

    if (!speechModelDownloaded) {
      setSpeechState((prev) => ({ ...prev, status: 'downloading' }));
    }

    startBackgroundDownloads({
      includeSpeechModel: true,
      includeSummary: false,
    }).catch((error) => {
      console.error('Failed to start speech model download:', error);
      if (!speechModelDownloaded) {
        setSpeechState((prev) => ({ ...prev, status: 'error', error: String(error) }));
      }
    });
  }, []);

  // Start the selected summary model only after the backend recommendation is known.
  useEffect(() => {
    if (summaryDownloadStartedRef.current) return;
    if (!selectedSummaryModel) return;
    summaryDownloadStartedRef.current = true;

    startSummaryDownload();
  }, [selectedSummaryModel]);

  // Listen to speech model download progress. Parakeet reports megabytes and
  // speed; Whisper reports a percentage only.
  useEffect(() => {
    const { provider, model, sizeMb } = speechModel;
    const events = speechDownloadEvents(provider);

    const unlistenProgress =
      provider === 'parakeet'
        ? listen<ParakeetDownloadProgressEvent>(events.progress, (event) => {
            const { modelName, progress, downloaded_mb, total_mb, speed_mbps, status } = event.payload;
            if (modelName !== model) return;

            if (status === 'cancelled') {
              setSpeechState((prev) => ({
                ...prev,
                status: 'cancelled',
                progress: 0,
                downloadedMb: 0,
                speedMbps: 0,
              }));
              setSpeechModelDownloaded(false);
              return;
            }

            setSpeechState((prev) => ({
              ...prev,
              status: status === 'completed' ? 'completed' : 'downloading',
              progress,
              downloadedMb: downloaded_mb ?? prev.downloadedMb,
              totalMb: total_mb ?? prev.totalMb,
              speedMbps: speed_mbps ?? prev.speedMbps,
            }));

            if (status === 'completed') {
              setSpeechModelDownloaded(true);
            }
          })
        : listen<{ modelName: string; progress: number }>(events.progress, (event) => {
            const { modelName, progress } = event.payload;
            if (modelName !== model) return;
            setSpeechState((prev) => ({
              ...prev,
              status: 'downloading',
              progress,
              downloadedMb: Math.round((sizeMb * progress) / 100),
              totalMb: sizeMb,
            }));
          });

    const unlistenComplete = listen<{ modelName: string }>(events.complete, (event) => {
      if (event.payload.modelName === model) {
        setSpeechState((prev) => ({ ...prev, status: 'completed', progress: 100 }));
        setSpeechModelDownloaded(true);
      }
    });

    const unlistenError = listen<{ modelName: string; error: string }>(events.error, (event) => {
      if (event.payload.modelName === model && !isAlreadyDownloading(event.payload.error)) {
        setSpeechState((prev) => ({
          ...prev,
          status: 'error',
          error: event.payload.error,
        }));
      }
    });

    return () => {
      unlistenProgress.then((fn) => fn());
      unlistenComplete.then((fn) => fn());
      unlistenError.then((fn) => fn());
    };
  }, [speechModel]);

  // Listen to Summary Model download progress (always downloading for builtin-ai)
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
      if (status === 'error' && isAlreadyDownloading(error)) return;
      if (selectedSummaryModel && model === selectedSummaryModel) {
        setSummaryState((prev) => ({
          ...prev,
          status: status === 'completed'
            ? 'completed'
            : status === 'error'
            ? 'error'
            : 'downloading',
          progress,
          downloadedMb: downloaded_mb ?? prev.downloadedMb,
          totalMb: (total_mb ?? prev.totalMb) || getSummaryModelSizeMb(model),
          speedMbps: speed_mbps ?? prev.speedMbps,
          error: status === 'error' ? error : undefined,
        }));

        if (status === 'completed' || progress >= 100) {
          setSummaryModelDownloaded(true);
        }
      }
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, [selectedSummaryModel]);

  useEffect(() => {
    const modelForSize = selectedSummaryModel || recommendedSummaryModel;
    if (!modelForSize) return;

    setSummaryState((prev) => ({
      ...prev,
      status: summaryModelDownloaded
        ? 'completed'
        : prev.status === 'completed'
        ? 'waiting'
        : prev.status,
      progress: summaryModelDownloaded
        ? 100
        : prev.status === 'completed'
        ? 0
        : prev.progress,
      totalMb: prev.totalMb || getSummaryModelSizeMb(modelForSize),
    }));
  }, [selectedSummaryModel, recommendedSummaryModel, summaryModelDownloaded]);

  const startSummaryDownload = async () => {
    if (!summaryModelDownloaded && selectedSummaryModel) {
      try {
        setSummaryState((prev) => ({
          ...prev,
          status: 'downloading',
          totalMb: getSummaryModelSizeMb(selectedSummaryModel),
        }));
        await startBackgroundDownloads({
          includeSpeechModel: false,
          includeSummary: true,
          summaryModel: selectedSummaryModel,
        });
      } catch (error) {
        console.error('Failed to start summary model download:', error);
        setSummaryState((prev) => ({ ...prev, status: 'error', error: String(error) }));
      }
    }
  };

  const handleContinue = async () => {
    // Verify actual model availability (catches state drift)
    try {
      const actuallyAvailable = await isSpeechModelReady(speechModel);

      if (actuallyAvailable && !speechModelDownloaded) {
        console.log('[DownloadProgressStep] Model available but state not updated');
        setSpeechModelDownloaded(true);
        setSpeechState((prev) => ({
          ...prev,
          status: 'completed',
          progress: 100,
        }));
      } else if (
        !actuallyAvailable &&
        (speechState.status === 'error' || speechState.status === 'cancelled')
      ) {
        toast.error('The transcription model is required.', {
          description: 'Select Try again to restart the download.',
        });
        return;
      }
    } catch (error) {
      console.warn('[DownloadProgressStep] Failed to verify model:', error);
    }

    // Check if downloads are complete for toast notification
    const downloadsComplete = speechState.status === 'completed' &&
      summaryState.status === 'completed';

    // Show toast if downloads still in progress
    if (!downloadsComplete) {
      toast.info('Downloads continue in the background.', {
        description: 'You can record once the transcription model is ready.',
        duration: 5000,
      });
    }

    if (isMac) {
      // macOS: Go to Permissions step (will complete after permissions granted)
      goNext();
    } else {
      // Non-macOS: show the done screen; "Start recording" there completes onboarding
      // (downloads continue in the background).
      setShowReady(true);
    }
  };

  // Non-macOS finish, from the done screen's "Start recording".
  const handleStart = async () => {
    setIsCompleting(true);
    try {
      // completeOnboarding(), a 100 ms pause so the state is saved, then window.location.reload().
      await finish({ delayMs: 100 });
    } catch (error) {
      console.error('Failed to complete onboarding:', error);
      toast.error("Couldn't finish setup.", {
        description: 'Try again.',
      });
      setIsCompleting(false);
    }
  };

  const speechFailed = speechState.status === 'error' || speechState.status === 'cancelled';
  const speechBusy = !speechModelDownloaded && !speechFailed;
  const continueLabel = speechBusy ? 'Downloading transcription model…' : 'Continue';

  if (showReady) {
    return <OnboardingReady onStart={handleStart} starting={isCompleting} />;
  }

  const summaryModelName = selectedSummaryModel || recommendedSummaryModel;
  const summarySize = getSummaryModelSizeLabel(summaryModelName);

  return (
    <OnboardingContainer
      title="Downloading models"
      description="You can continue once the transcription model is ready."
      step={3}
      allowStepNavigation
      footer={
        <>
          <Button
            size="lg"
            className="min-w-[220px]"
            onClick={handleContinue}
            disabled={!speechModelDownloaded}
            aria-busy={speechBusy || undefined}
          >
            {speechBusy && <Spinner size={14} className="text-current" />}
            {continueLabel}
          </Button>
          {/* Shown once the transcription model is ready and the summary model is still downloading. */}
          {speechModelDownloaded && !summaryModelDownloaded && (
            <p className="text-center text-footnote text-muted" role="status">
              The summary model keeps downloading in the background.
            </p>
          )}
        </>
      }
    >
      <SettingsGroup>
        <DownloadRow
          title="Transcription model"
          detail={speechModel.sizeMb ? `${speechModel.label} · about ${speechModel.sizeMb} MB` : speechModel.label}
          state={speechState}
          onRetry={handleRetryDownload}
        />

        <DownloadRow
          title="Summary model"
          detail={[summaryModelName, summarySize].filter(Boolean).join(' · ')}
          state={summaryState}
          sizeUnit="MB"
          onRetry={handleRetrySummaryDownload}
        />
      </SettingsGroup>
    </OnboardingContainer>
  );
}

interface DownloadRowProps {
  title: string;
  /** Model name and size, shown under the title. */
  detail: string;
  state: DownloadState;
  sizeUnit?: string;
  onRetry: () => void;
}

/** One model as a grouped-list row: name and size, a status on the right, a thin bar while downloading. */
function DownloadRow({ title, detail, state, sizeUnit = 'MB', onRetry }: DownloadRowProps) {
  const downloading = state.status === 'downloading';
  const failed = state.status === 'error' || state.status === 'cancelled';
  const name = title.toLowerCase();

  return (
    <section aria-label={title} className="px-4 py-3">
      <div className="flex min-h-8 items-center gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-body font-medium text-ink">{title}</h2>
          {detail && <p className="mt-0.5 truncate text-small text-muted tabular-nums">{detail}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2 text-footnote tabular-nums" aria-live="polite">
          {state.status === 'waiting' && <span className="text-muted">Waiting…</span>}
          {downloading && <span className="font-medium text-ink">{Math.round(state.progress)}%</span>}
          {state.status === 'completed' && (
            <span className="flex items-center gap-1.5 text-muted">
              <Check className="size-4 text-ok" strokeWidth={2.5} aria-hidden="true" />
              Downloaded
            </span>
          )}
          {failed && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={onRetry}
              aria-label={`Try downloading the ${name} again`}
            >
              Try again
            </Button>
          )}
        </div>
      </div>

      {downloading && (
        <div className="mt-3 space-y-1.5">
          <Progress value={state.progress} label={`Downloading ${name}`} />
          <p className="text-small text-muted tabular-nums">
            {state.downloadedMb.toFixed(1)} of {state.totalMb.toFixed(1)} {sizeUnit}
            {state.speedMbps > 0 && (
              <>
                {' · '}
                {state.speedMbps.toFixed(1)} {sizeUnit}/s
              </>
            )}
          </p>
        </div>
      )}

      {failed && (
        <div className="mt-2" role="alert">
          <p className="text-small text-rec">
            {state.status === 'cancelled' ? 'Download cancelled.' : `Couldn't download the ${name}.`}
          </p>
          {state.error && <p className="mt-0.5 break-words text-small text-muted">{state.error}</p>}
        </div>
      )}
    </section>
  );
}
