import type { StopOutcome } from '@/services/recordingService';

import { invoke } from '@tauri-apps/api/core';
import { appDataDir } from '@tauri-apps/api/path';
import { listen } from '@tauri-apps/api/event';
import { useCallback, useEffect, useState } from 'react';
import { Play, Pause, Bookmark } from 'lucide-react';
import { bookmarkShortcutLabel } from '@/lib/bookmarks';
import { toast } from 'sonner';
import { SummaryResponse } from '@/types/summary';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import type { TranscriptionErrorPayload } from '@/services/transcriptService';

interface RecordingControlsProps {
  isRecording: boolean;
  /** @deprecated No longer drawn; kept so existing callers and tests compile. */
  barHeights?: string[];
  onRecordingStop: (callApi?: boolean) => void;
  onRecordingStart: () => void;
  onTranscriptReceived: (summary: SummaryResponse) => void;
  onTranscriptionError?: (message: string) => void;
  onStopInitiated?: () => void; // Called once the native stop succeeded and post-processing starts
  isRecordingDisabled: boolean;
  isParentProcessing: boolean;
  selectedDevices?: {
    micDevice: string | null;
    systemDevice: string | null;
  };
  meetingName?: string;
}

interface DeviceError {
  title: string;
  message: string;
}

/** "System Settings" on macOS, "Settings" elsewhere. */
function settingsAppName(): string {
  return typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('mac')
    ? 'System Settings'
    : 'Settings';
}

/** Turns a start error into a title and guidance. Order and substring checks match the native error texts. */
function describeStartError(errorMsg: string): DeviceError {
  const settings = settingsAppName();
  if (errorMsg.startsWith('Your saved ') && errorMsg.includes('Choose a device in Recording Settings.')) {
    return { title: 'Choose an audio device', message: errorMsg };
  }
  if (errorMsg.includes('microphone') || errorMsg.includes('mic') || errorMsg.includes('input')) {
    return {
      title: "Couldn't use the microphone",
      message: `Check that it's connected, that Swaraloka has microphone access in ${settings}, and that no other app is using it.`,
    };
  }
  if (errorMsg.includes('system audio') || errorMsg.includes('speaker') || errorMsg.includes('output')) {
    return {
      title: "Couldn't capture system audio",
      message:
        settings === 'System Settings'
          ? 'Allow Screen & System Audio Recording for Swaraloka in System Settings, then try again.'
          : 'Check your output device in Settings, then try again.',
    };
  }
  if (errorMsg.includes('permission')) {
    return {
      title: "Couldn't start recording",
      message: `Allow microphone access${settings === 'System Settings' ? ' and Screen & System Audio Recording' : ''} in ${settings}, then restart Swaraloka.`,
    };
  }
  return {
    title: "Couldn't start recording",
    message: 'Check your audio devices and try again.',
  };
}

function isNoRecordingError(error: unknown): boolean {
  if (error instanceof Error) return error.message.includes('No recording in progress');
  if (typeof error === 'string') return error.includes('No recording in progress');
  if (error && typeof error === 'object' && 'toString' in error) {
    return String(error).includes('No recording in progress');
  }
  return false;
}

/** `MM:SS` like the transcript's times (minutes unbounded). */
function formatMarkTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const m = Math.floor(total / 60).toString().padStart(2, '0');
  const s = (total % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

// Round controls keep the global focus ring (2px --brand, 2px offset) from globals.css.
const ROUND = 'inline-flex shrink-0 items-center justify-center rounded-full transition-[background-color,opacity,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:transform-none disabled:pointer-events-none disabled:opacity-40';

/**
 * Record button (idle) or Pause/Resume and Stop (recording), in the style of Voice Memos:
 *   - Record: 72px, a 3px --ink ring with a 4px gap around a --rec circle.
 *   - Pause/Resume: 48px round --bg button with an icon.
 *   - Stop: 64px --brand circle with a rounded square in --on-brand.
 *   - Mark: 48px round --bg button that marks the current moment (also the tray and a shortcut).
 *
 * Native <button> order is part of the test contract: while recording, index 0 is pause/resume,
 * index 1 is stop and index 2 is mark; while idle, index 0 is start. Any other button (the error
 * close button) comes after.
 */
export const RecordingControls: React.FC<RecordingControlsProps> = ({
  isRecording,
  onRecordingStop,
  onRecordingStart,
  onTranscriptionError,
  onStopInitiated,
  isRecordingDisabled,
  isParentProcessing,
}) => {
  // Pause and stop state come from the backend-synced context (also updated by tray actions).
  const recordingState = useRecordingState();
  const isPaused = recordingState.isPaused;
  const isGloballyStopping = recordingState.isStopping;
  const isStartingRecording = recordingState.isStartingRecording;

  const [isProcessing, setIsProcessing] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [isPausing, setIsPausing] = useState(false);
  const [isResuming, setIsResuming] = useState(false);
  const [deviceError, setDeviceError] = useState<DeviceError | null>(null);
  // Briefly confirms a mark, whether it came from the button, the tray or the shortcut.
  const [markedAt, setMarkedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!isRecording) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unlisten = listen<{ at: number }>('bookmark-added', (event) => {
      if (typeof event.payload?.at !== 'number') return;
      setMarkedAt(event.payload.at);
      clearTimeout(timer);
      timer = setTimeout(() => setMarkedAt(null), 2000);
    });
    return () => {
      clearTimeout(timer);
      setMarkedAt(null);
      void unlisten.then((stop) => stop());
    };
  }, [isRecording]);

  const handleMarkMoment = useCallback(() => {
    invoke('mark_moment').catch((error) => console.warn('Moment not marked:', error));
  }, []);

  // Probe the native side once so a broken bridge is visible early.
  useEffect(() => {
    invoke('is_recording').catch((error) => {
      console.error('Tauri initialization error:', error);
      toast.error("Couldn't connect to the recorder. Restart Swaraloka.");
    });
  }, []);

  const handleStartRecording = useCallback(async () => {
    if (isStarting || isStartingRecording) return;
    setDeviceError(null);
    setIsStarting(true);
    try {
      // Checks the model, shows toasts/modals and starts the native recording.
      await onRecordingStart();
    } catch (error) {
      console.error('Failed to start recording:', error);
      setDeviceError(describeStartError(error instanceof Error ? error.message : String(error)));
    } finally {
      setIsStarting(false);
    }
  }, [onRecordingStart, isStarting, isStartingRecording]);

  const stopRecordingAction = useCallback(async () => {
    try {
      setIsProcessing(true);
      const dataDir = await appDataDir();
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const savePath = `${dataDir}/recording-${timestamp}.wav`;
      const result = await invoke<StopOutcome>('stop_recording', {
        args: {
          save_path: savePath,
        },
      });
      // Another caller (tray, second click) owns the shutdown.
      if (result !== 'stopped') return;
      onStopInitiated?.();
      setIsProcessing(false);
      onRecordingStop(true);
    } catch (error) {
      console.error('Failed to stop recording:', error);
      if (isNoRecordingError(error)) return;
      setIsProcessing(false);
      onRecordingStop(false);
    } finally {
      setIsProcessing(false);
      setIsStopping(false);
    }
  }, [onRecordingStop, onStopInitiated]);

  const handleStopRecording = useCallback(async () => {
    if (!isRecording || isStarting || isStopping || isGloballyStopping || isStartingRecording) return;
    setIsStopping(true);
    await stopRecordingAction();
  }, [isRecording, isStarting, isStopping, isGloballyStopping, isStartingRecording, stopRecordingAction]);

  const handlePauseRecording = useCallback(async () => {
    if (!isRecording || isPaused || isPausing) return;
    setIsPausing(true);
    try {
      // isPaused comes back through the recording-paused event.
      await invoke('pause_recording');
    } catch (error) {
      console.error('Failed to pause recording:', error);
      toast.error("Couldn't pause the recording.");
    } finally {
      setIsPausing(false);
    }
  }, [isRecording, isPaused, isPausing]);

  const handleResumeRecording = useCallback(async () => {
    if (!isRecording || !isPaused || isResuming) return;
    setIsResuming(true);
    try {
      // isPaused comes back through the recording-resumed event.
      await invoke('resume_recording');
    } catch (error) {
      console.error('Failed to resume recording:', error);
      toast.error("Couldn't resume the recording.");
    } finally {
      setIsResuming(false);
    }
  }, [isRecording, isPaused, isResuming]);

  useEffect(() => {
    let unsubscribes: (() => void)[] = [];
    let cancelled = false;

    const setupListeners = async () => {
      try {
        // Plain-text transcription error: the recording is treated as stopped.
        const transcriptError = await listen<string>('transcript-error', (event) => {
          console.error('Transcription error received');
          setIsProcessing(false);
          onRecordingStop(false);
          onTranscriptionError?.(event.payload);
        });

        // Structured error. Toasts and the model selector are handled by useModalState.
        // An 'active'-phase error does not stop the native recording, so the UI state is left as
        // it is: the user still sees the recording and can stop it (which saves the audio). The old
        // code called onRecordingStop(false) here, which showed idle while the backend kept recording.
        const transcriptionError = await listen<TranscriptionErrorPayload>('transcription-error', (event) => {
          console.error('Transcription error received, phase:', event.payload.phase);
          setIsProcessing(false);
        });

        unsubscribes = [transcriptError, transcriptionError];
        if (cancelled) unsubscribes.forEach((fn) => fn());
      } catch (error) {
        console.error('Failed to set up recording event listeners:', error);
      }
    };

    setupListeners();
    return () => {
      cancelled = true;
      unsubscribes.forEach((unsubscribe) => {
        if (typeof unsubscribe === 'function') unsubscribe();
      });
    };
  }, [onRecordingStop, onTranscriptionError]);

  const showProcessing = (isProcessing || isGloballyStopping) && !isParentProcessing;
  const startBusy = isStarting || isStartingRecording;
  const transientLabel = isPausing
    ? 'Pausing…'
    : isResuming
      ? 'Resuming…'
      : isStopping
        ? 'Stopping…'
        : markedAt !== null
          ? `Marked at ${formatMarkTime(markedAt)}`
          : '';

  return (
    <div className="flex w-full flex-col items-center gap-3">
      {showProcessing ? (
        <div className="flex h-16 items-center text-body text-muted" role="status">
          Saving recording…
        </div>
      ) : !isRecording ? (
        <>
          <button
            type="button"
            onClick={() => {
              handleStartRecording();
            }}
            disabled={startBusy || isProcessing || isRecordingDisabled}
            aria-label="Start recording"
            aria-busy={startBusy || undefined}
            title="Start recording"
            className={`group size-[72px] border-[3px] border-ink p-1 ${ROUND}`}
          >
            <span className="flex size-full items-center justify-center rounded-full bg-rec transition-opacity duration-150 ease-out group-hover:opacity-90">
              {startBusy ? (
                <span
                  aria-hidden="true"
                  className="inline-block size-5 animate-spin rounded-full border-2 border-on-rec border-r-transparent motion-reduce:animate-none"
                />
              ) : null}
            </span>
          </button>
          <span className="sr-only" role="status" aria-live="polite">
            {startBusy ? 'Starting recording…' : ''}
          </span>
        </>
      ) : (
        <>
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => {
                if (isPaused) handleResumeRecording();
                else handlePauseRecording();
              }}
              disabled={isPausing || isResuming || isStopping}
              aria-label={isPaused ? 'Resume' : 'Pause'}
              title={isPaused ? 'Resume' : 'Pause'}
              className={`size-12 bg-bg text-ink shadow-[0_0_0_1px_rgb(var(--border))] hover:bg-fill ${ROUND}`}
            >
              {isPaused ? (
                <Play className="size-5 fill-current" aria-hidden="true" />
              ) : (
                <Pause className="size-5 fill-current" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                handleStopRecording();
              }}
              disabled={isStopping || isPausing || isResuming || isStartingRecording}
              aria-label="Stop recording"
              title="Stop recording"
              className={`size-16 bg-brand hover:bg-brand-2 ${ROUND}`}
            >
              <span aria-hidden="true" className="size-[22px] rounded-[6px] bg-on-brand" />
            </button>

            <button
              type="button"
              onClick={handleMarkMoment}
              disabled={isStopping || isStartingRecording}
              aria-label="Mark this moment"
              title={`Mark this moment (${bookmarkShortcutLabel()})`}
              className={`size-12 bg-bg text-ink shadow-[0_0_0_1px_rgb(var(--border))] hover:bg-fill ${ROUND}`}
            >
              <Bookmark className="size-5" aria-hidden="true" />
            </button>
          </div>
          <span className="h-4 text-small text-muted" role="status" aria-live="polite">
            {transientLabel}
          </span>
        </>
      )}

      {deviceError && (
        <div role="alert" className="flex w-full max-w-md flex-col items-center gap-1 text-center">
          <p className="text-body font-medium text-rec">{deviceError.title}</p>
          <p className="whitespace-pre-line text-footnote text-muted">{deviceError.message}</p>
          <button
            type="button"
            onClick={() => setDeviceError(null)}
            className="mt-1 rounded-full px-2 text-footnote font-medium text-ink transition-colors hover:bg-fill"
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
};
