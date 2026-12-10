import { lazy, Suspense, useState, useEffect, useMemo } from 'react';
import { liveSpeakerName } from '@/lib/speakers';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { RecordingControls } from '@/components/RecordingControls';
import { PermissionWarning } from '@/components/PermissionWarning';
import { TranscriptRecovery } from '@/components/TranscriptRecovery';
import { VirtualizedTranscriptView } from '@/components/VirtualizedTranscriptView';
import {
  DeviceLine,
  ModelMissingLine,
  RecentMeetings,
  RecordingHeader,
  ShutdownProgress,
  newestMeetings,
  type RecordPhase,
} from '@/components/home/RecordStage';
import { useSidebar, type CurrentMeeting } from '@/components/Sidebar/SidebarProvider';
import { usePermissionCheck } from '@/hooks/usePermissionCheck';
import { useRecordingState, RecordingStatus } from '@/contexts/RecordingStateContext';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { useConfig } from '@/contexts/ConfigContext';
import { useModalState } from '@/hooks/useModalState';
import { useRecordingStateSync } from '@/hooks/useRecordingStateSync';
import { useRecordingStart } from '@/hooks/useRecordingStart';
import { useRecordingStop } from '@/hooks/useRecordingStop';
import { useRecordingBookmarks } from '@/hooks/useRecordingBookmarks';
import { useTranscriptRecovery } from '@/hooks/useTranscriptRecovery';
import { useIsLinux } from '@/hooks/usePlatform';
import { indexedDBService } from '@/services/indexedDBService';
import { useRouter } from '@/lib/navigation';
import { useDraftMeetingTitle } from '@/lib/meetingTitle';
import { getProviderCommands } from '@/lib/transcription-model-readiness';
import { textLinkClasses } from '@/components/ui/button';

// The settings dialogs pull in the model managers; load them the first time one opens.
const SettingsModals = lazy(() =>
  import('./_components/SettingsModal').then((m) => ({ default: m.SettingsModals })),
);

function phaseFor(status: RecordingStatus, isRecording: boolean): RecordPhase {
  switch (status) {
    case RecordingStatus.STOPPING:
      return 'stopping';
    case RecordingStatus.PROCESSING_TRANSCRIPTS:
      return 'finalizing';
    case RecordingStatus.SAVING:
      return 'saving';
    case RecordingStatus.COMPLETED:
      return 'saved';
    default:
      if (isRecording) return 'recording';
      if (status === RecordingStatus.STARTING) return 'starting';
      return 'idle';
  }
}

/**
 * True when the selected local transcription engine has no model installed, false when it has
 * one, null while unknown (or for cloud providers). Same checks as the recording start path.
 */
function useTranscriptionModelMissing(recheckKey: string, enabled: boolean): boolean | null {
  const [missing, setMissing] = useState<boolean | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    (async () => {
      try {
        const config = await invoke<{ provider?: string } | null>('api_get_transcript_config');
        const commands = getProviderCommands(config?.provider || 'parakeet');
        if (!commands) {
          if (!cancelled) setMissing(null);
          return;
        }
        await invoke(commands.initialize);
        const available = await invoke<boolean>(commands.hasAvailableModels);
        if (!cancelled) setMissing(!available);
      } catch (error) {
        console.error('Failed to check the transcription model:', error);
        if (!cancelled) setMissing(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [recheckKey, enabled]);
  return missing;
}

/** Home: the recorder card with the live transcript, and the recent meetings below it. */
export default function Home() {
  // Page-local recording flag (kept for the start/stop hooks); the UI reads the global state.
  const [isRecording, setIsRecordingState] = useState(false);
  const [showRecoveryDialog, setShowRecoveryDialog] = useState(false);
  // Optional title for the next recording; empty means the generated "Meeting ..." name.
  // Shared with the sidebar and tray start paths; cleared when a recording starts or Home unmounts.
  const [draftTitle, setDraftTitle] = useDraftMeetingTitle();
  useEffect(() => () => setDraftTitle(''), [setDraftTitle]);

  const { meetingTitle, transcripts, copyTranscript } = useTranscripts();
  const { transcriptModelConfig, selectedDevices, selectedLanguage, showConfidenceIndicator } = useConfig();
  const recordingState = useRecordingState();
  const bookmarks = useRecordingBookmarks(recordingState.isRecording);
  const { status, isStopping, isProcessing, isPaused, activeDuration } = recordingState;

  const { hasMicrophone, hasSystemAudio, isChecking, checkPermissions } = usePermissionCheck();
  const isLinux = useIsLinux();
  const { setIsMeetingActive, refetchMeetings, meetings, setCurrentMeeting } = useSidebar();
  const { modals, messages, showModal, hideModal } = useModalState(transcriptModelConfig);
  const anyModalOpen = Object.values(modals).some(Boolean);
  // Re-checked when the transcription settings change or a settings dialog closes.
  const modelMissing =
    useTranscriptionModelMissing(
      `${transcriptModelConfig.provider}:${transcriptModelConfig.model}:${anyModalOpen}`,
      !anyModalOpen && !recordingState.isRecording,
    ) === true;
  // Stays true once a dialog has opened, so the lazy dialogs stay mounted afterwards.
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  useEffect(() => {
    if (anyModalOpen) setSettingsLoaded(true);
  }, [anyModalOpen]);
  const { isRecordingDisabled, setIsRecordingDisabled } = useRecordingStateSync(
    isRecording,
    setIsRecordingState,
    setIsMeetingActive,
  );
  const { handleRecordingStart } = useRecordingStart(isRecording, setIsRecordingState, showModal);
  const { handleRecordingStop, setIsStopping } = useRecordingStop(setIsRecordingState, setIsRecordingDisabled);

  const {
    recoverableMeetings,
    checkForRecoverableTranscripts,
    recoverMeeting,
    loadMeetingTranscripts,
    deleteRecoverableMeeting,
  } = useTranscriptRecovery();

  const router = useRouter();

  // Startup recovery check (skipped while a recording is running or being saved).
  useEffect(() => {
    const performStartupChecks = async () => {
      try {
        if (
          recordingState.isRecording ||
          status === RecordingStatus.STOPPING ||
          status === RecordingStatus.PROCESSING_TRANSCRIPTS ||
          status === RecordingStatus.SAVING
        ) {
          return;
        }

        // 1. Clean up old meetings (7+ days)
        try {
          await indexedDBService.deleteOldMeetings(7);
        } catch (error) {
          console.warn('Failed to clean up old meetings:', error);
        }

        // 2. Clean up saved meetings (24+ hours after save)
        try {
          await indexedDBService.deleteSavedMeetings(24);
        } catch (error) {
          console.warn('Failed to clean up saved meetings:', error);
        }

        // 3. Check for recoverable meetings
        await checkForRecoverableTranscripts();
      } catch (error) {
        console.error('Failed to perform startup checks:', error);
      }
    };

    performStartupChecks();
  }, [checkForRecoverableTranscripts, recordingState.isRecording, status]);

  // Show the recovery dialog at most once per session.
  useEffect(() => {
    if (recoverableMeetings.length > 0) {
      const shownThisSession = sessionStorage.getItem('recovery_dialog_shown');
      if (!shownThisSession) {
        setShowRecoveryDialog(true);
        sessionStorage.setItem('recovery_dialog_shown', 'true');
      }
    }
  }, [recoverableMeetings]);

  const handleRecovery = async (meetingId: string) => {
    try {
      const result = await recoverMeeting(meetingId);

      if (result.success) {
        // The meeting opens below, so the toast only reports what couldn't be recovered.
        toast.success(
          result.audioRecoveryStatus?.status === 'success' ? 'Meeting recovered.' : 'Meeting recovered without audio.',
        );

        await refetchMeetings();

        // No meetings left: allow the dialog again next session.
        if (recoverableMeetings.length === 0) {
          sessionStorage.removeItem('recovery_dialog_shown');
        }

        if (result.meetingId) {
          setTimeout(() => {
            router.push(`/meeting-details?id=${result.meetingId}`);
          }, 2000);
        }
      }
    } catch (error) {
      toast.error("Couldn't recover the meeting.", {
        description: error instanceof Error ? error.message : undefined,
      });
      throw error;
    }
  };

  const handleDialogClose = () => {
    setShowRecoveryDialog(false);
    if (recoverableMeetings.length === 0) {
      sessionStorage.removeItem('recovery_dialog_shown');
    }
  };

  const isProcessingStop = status === RecordingStatus.PROCESSING_TRANSCRIPTS || isProcessing;
  const phase = phaseFor(status, recordingState.isRecording);
  const isLive = phase === 'recording';
  const isShuttingDown = phase === 'stopping' || phase === 'finalizing' || phase === 'saving' || phase === 'saved';
  const isIdle = phase === 'idle' || phase === 'starting';
  // While recording or saving, the card fills the panel and holds the live transcript.
  const inSession = isLive || isShuttingDown;
  const hasTranscript = transcripts.length > 0;

  // Controls stay mounted while stopping (they own the stop call); hidden while saving.
  const showControls =
    (hasMicrophone || recordingState.isRecording || isChecking) &&
    phase !== 'finalizing' &&
    phase !== 'saving' &&
    phase !== 'saved';
  const showPermissionWarning = isIdle && !isChecking && !isLinux && (!hasMicrophone || !hasSystemAudio);
  const liveTitle = meetingTitle && meetingTitle !== '+ New Call' ? meetingTitle : undefined;
  const heading = inSession ? liveTitle ?? 'Untitled' : 'New recording';

  // Devices can be changed only before a recording starts.
  const openDevices = isIdle ? () => showModal('deviceSettings') : undefined;
  const recent = useMemo(() => newestMeetings(meetings), [meetings]);

  const openMeeting = (meeting: CurrentMeeting) => {
    setCurrentMeeting({ id: meeting.id, title: meeting.title });
    router.push(`/meeting-details?id=${meeting.id}`);
  };

  const segments = useMemo(
    () =>
      transcripts.map((t) => ({
        id: t.id,
        timestamp: t.audio_start_time ?? 0,
        endTime: t.audio_end_time,
        text: t.text,
        confidence: t.confidence,
        speaker: liveSpeakerName(t.speaker),
      })),
    [transcripts],
  );

  const controls = showControls ? (
    <RecordingControls
      isRecording={recordingState.isRecording}
      onRecordingStop={(callApi = true) => handleRecordingStop(callApi)}
      onRecordingStart={() => handleRecordingStart()}
      onTranscriptReceived={() => {}}
      onStopInitiated={() => setIsStopping(true)}
      onTranscriptionError={(message) => {
        showModal('errorAlert', message);
      }}
      isRecordingDisabled={isRecordingDisabled || (isChecking && !recordingState.isRecording)}
      isParentProcessing={isProcessingStop}
      selectedDevices={selectedDevices}
      meetingName={meetingTitle}
    />
  ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {(settingsLoaded || anyModalOpen) && (
        <Suspense fallback={null}>
          <SettingsModals modals={modals} messages={messages} onClose={hideModal} />
        </Suspense>
      )}

      <TranscriptRecovery
        isOpen={showRecoveryDialog}
        onClose={handleDialogClose}
        recoverableMeetings={recoverableMeetings}
        onRecover={handleRecovery}
        onDelete={deleteRecoverableMeeting}
        onLoadPreview={loadMeetingTranscripts}
      />

      <div className={`flex min-h-0 flex-1 flex-col ${inSession ? 'overflow-hidden' : 'custom-scrollbar overflow-y-auto'}`}>
        <div
          className={`mx-auto flex w-full max-w-[760px] flex-col gap-6 px-6 py-6 min-[1000px]:gap-8 min-[1000px]:px-8 min-[1000px]:py-8 ${
            inSession ? 'min-h-0 flex-1' : ''
          }`}
        >
          <header className="flex min-w-0 items-center justify-between gap-4">
            <h1 className="truncate text-display text-ink" title={inSession ? heading : undefined}>
              {heading}
            </h1>
          </header>

          <section
            aria-label="Recorder"
            className={`flex flex-col rounded-panel bg-subtle p-6 ${inSession ? 'min-h-0 flex-1' : ''}`}
          >
            {isIdle && (
              <div className="flex flex-col gap-6">
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor="new-meeting-title" className="sr-only">
                    Meeting title
                  </label>
                  <input
                    id="new-meeting-title"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    placeholder="Untitled"
                    maxLength={200}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={phase === 'starting'}
                    className="w-full border-0 border-b border-transparent bg-transparent pb-1 text-heading text-ink outline-none transition-colors duration-150 ease-out placeholder:text-muted focus:border-ink/30 focus-visible:outline-none disabled:opacity-60"
                  />
                  <div className="flex min-w-0">
                    <DeviceLine selectedDevices={selectedDevices} onOpenPicker={openDevices} />
                  </div>
                </div>

                <div className="flex justify-center">{controls}</div>

                {modelMissing && <ModelMissingLine onOpenSettings={() => router.push('/settings?tab=transcription')} />}

                {showPermissionWarning && (
                  <PermissionWarning
                    hasMicrophone={hasMicrophone}
                    hasSystemAudio={hasSystemAudio}
                    onRecheck={checkPermissions}
                    isRechecking={isChecking}
                  />
                )}

                {hasTranscript && (
                  <div className="flex flex-col gap-3">
                    <p className="text-center text-footnote text-muted">
                      The last transcript wasn't saved. It's below, and a new recording replaces it.{' '}
                      <button type="button" onClick={copyTranscript} className={textLinkClasses}>
                        Copy transcript
                      </button>
                    </p>
                    <div className="-mx-6 h-72 min-h-0 border-t border-border">
                      <VirtualizedTranscriptView
                        segments={segments}
                        showConfidence={showConfidenceIndicator}
                        showRecordingStatus={false}
                        disableAutoScroll
                        contentClassName="px-6 py-3"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {inSession && (
              <>
                {isLive ? (
                  <RecordingHeader
                    isPaused={isPaused}
                    seconds={activeDuration ?? 0}
                    config={transcriptModelConfig}
                    language={selectedLanguage}
                  />
                ) : (
                  <ShutdownProgress phase={phase} />
                )}

                <div className="-mx-6 mt-6 min-h-0 flex-1">
                  <VirtualizedTranscriptView
                    segments={segments}
                    isRecording={recordingState.isRecording}
                    isPaused={isPaused}
                    isProcessing={isProcessingStop}
                    isStopping={isStopping}
                    enableStreaming={recordingState.isRecording}
                    showConfidence={showConfidenceIndicator}
                    showRecordingStatus={false}
                    bookmarks={bookmarks}
                    size="lg"
                    contentClassName="px-6 pb-3"
                    emptyState={<p className="text-body text-muted">No transcript.</p>}
                  />
                </div>

                {/* Hidden (not unmounted) while saving: the controls own the in-flight stop call. */}
                <div className={isLive ? 'flex shrink-0 justify-center pt-4' : 'hidden'}>{controls}</div>
              </>
            )}
          </section>

          {isIdle && <RecentMeetings meetings={recent} onOpen={openMeeting} />}
        </div>
      </div>
    </div>
  );
}
