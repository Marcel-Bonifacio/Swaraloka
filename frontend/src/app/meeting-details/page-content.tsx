import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { withoutKeys } from '@/lib/apiKeys';
import { emit } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import type { MeetingSummary, SummaryProcessResponse, TranscriptSegmentData } from '@/types';
import type { ModelConfig } from '@/components/ModelSettingsModal';
import { TranscriptPanel } from '@/components/MeetingDetails/TranscriptPanel';
import { SummaryPanel } from '@/components/MeetingDetails/SummaryPanel';
import { MeetingHeader } from '@/components/MeetingDetails/MeetingHeader';
import { useSendTo, type SendTarget } from '@/hooks/meeting-details/useSendTo';
import { MeetingDetailsSplitView, type MeetingDetailsTab } from '@/components/MeetingDetails/MeetingDetailsSplitView';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { defaultMeetingTab, hasVisibleSummaryContent } from '@/lib/summary-content';

// Custom hooks
import { useMeetingData } from '@/hooks/meeting-details/useMeetingData';
import { useSummaryGeneration } from '@/hooks/meeting-details/useSummaryGeneration';
import { useTemplates } from '@/hooks/meeting-details/useTemplates';
import { useCopyOperations } from '@/hooks/meeting-details/useCopyOperations';
import { useMeetingOperations } from '@/hooks/meeting-details/useMeetingOperations';
import { useSpeakers } from '@/hooks/meeting-details/useSpeakers';
import { SpeakerName } from '@/components/MeetingDetails/SpeakerName';
import { useConfig } from '@/contexts/ConfigContext';

// The tab picked last, remembered for this session only (state, not storage).
let sessionTab: MeetingDetailsTab | null = null;

/** Recording length from the last segment, known only once every segment is loaded. */
function transcriptDuration(segments: TranscriptSegmentData[] | undefined, complete: boolean): number | null {
  if (!complete || !segments || segments.length === 0) return null;
  let end = 0;
  for (const segment of segments) {
    end = Math.max(end, segment.endTime ?? segment.timestamp ?? 0);
  }
  return end > 0 ? end : null;
}

export default function PageContent({
  meeting,
  summaryData,
  initialSummary,
  shouldAutoGenerate = false,
  onAutoGenerateComplete,
  onMeetingUpdated,
  onRefetchTranscripts,
  onSpeakersChanged,
  // Pagination props for efficient transcript loading
  segments,
  hasMore,
  isLoadingMore,
  totalCount,
  loadedCount,
  onLoadMore,
}: {
  meeting: any;
  summaryData: MeetingSummary | null;
  initialSummary: SummaryProcessResponse | null;
  shouldAutoGenerate?: boolean;
  onAutoGenerateComplete?: () => void;
  onMeetingUpdated?: () => Promise<void>;
  onRefetchTranscripts?: () => Promise<void>;
  /** Re-reads speaker names without reloading the transcript. */
  onSpeakersChanged?: () => Promise<void>;
  // Pagination props
  segments?: TranscriptSegmentData[];
  hasMore?: boolean;
  isLoadingMore?: boolean;
  totalCount?: number;
  loadedCount?: number;
  onLoadMore?: () => void;
}) {
  // State
  const [customPrompt, setCustomPrompt] = useState<string>('');
  const isRecording = false;
  // Default: the tab picked last in this session; otherwise Summary when one exists (or is being
  // written), else Transcript.
  const [activeTab, setActiveTab] = useState<MeetingDetailsTab>(() =>
    defaultMeetingTab(sessionTab, summaryData, initialSummary?.status),
  );

  // Function registered by SummaryPanel that opens the summary model dialog
  const openModelSettingsRef = useRef<(() => void) | null>(null);
  const userPickedTabRef = useRef(false);
  const previousSummaryStatusRef = useRef<string | null>(null);
  const autoGenerationStartedMeetingIdRef = useRef<string | null>(null);

  // Get model config from ConfigContext
  const { modelConfig, setModelConfig, isModelConfigLoading } = useConfig();
  const { currentMeeting } = useSidebar();

  // Custom hooks
  const meetingData = useMeetingData({ meeting, summaryData, onMeetingUpdated });
  const templates = useTemplates();
  const { setMeetingTitle } = meetingData;
  const speakers = useSpeakers(meeting.id, async () => {
    await (onSpeakersChanged ?? onRefetchTranscripts)?.();
  });
  const { people, nameSpeaker } = speakers;
  const renderSpeaker = useCallback(
    (segment: TranscriptSegmentData) => <SpeakerName segment={segment} people={people} onName={nameSpeaker} />,
    [people, nameSpeaker],
  );

  // Follow renames made elsewhere (for example in the sidebar).
  useEffect(() => {
    if (currentMeeting && currentMeeting.id === meeting.id && currentMeeting.title) {
      setMeetingTitle(currentMeeting.title);
    }
  }, [currentMeeting, meeting.id, setMeetingTitle]);

  // Moments marked while this meeting was recorded.
  const [bookmarks, setBookmarks] = useState<number[]>([]);
  useEffect(() => {
    let active = true;
    setBookmarks([]);
    invoke<number[]>('get_meeting_bookmarks', { meetingId: meeting.id })
      .then((list) => {
        if (active) setBookmarks(list ?? []);
      })
      .catch((error) => console.warn('Marked moments not loaded:', error));
    return () => {
      active = false;
    };
  }, [meeting.id]);

  const handleRegisterModalOpen = useCallback((openFn: () => void) => {
    openModelSettingsRef.current = openFn;
  }, []);

  const handleOpenModelSettings = useCallback(() => {
    if (openModelSettingsRef.current) {
      openModelSettingsRef.current();
    } else {
      console.warn('Model settings dialog is not registered yet');
    }
  }, []);

  // Save model config to backend database and sync via event
  const handleSaveModelConfig = async (config?: ModelConfig) => {
    if (!config) return;
    try {
      await invoke('api_save_model_config', {
        provider: config.provider,
        model: config.model,
        whisperModel: config.whisperModel,
        apiKey: config.apiKey ?? null,
        ollamaEndpoint: config.ollamaEndpoint ?? null,
      });

      // Emit event so ConfigContext and other listeners stay in sync
      await emit('model-config-updated', withoutKeys(config));

      toast.success('Summary model saved.');
    } catch (error) {
      console.error('Failed to save model config:', error);
      toast.error("Couldn't save the summary model.");
    }
  };

  const summaryGeneration = useSummaryGeneration({
    initialSummary,
    meeting,
    transcripts: meetingData.transcripts,
    modelConfig: modelConfig,
    isModelConfigLoading,
    selectedTemplate: templates.selectedTemplate,
    onMeetingUpdated,
    updateMeetingTitle: meetingData.updateMeetingTitle,
    setAiSummary: meetingData.setAiSummary,
    onOpenModelSettings: handleOpenModelSettings,
  });

  const sendTo = useSendTo({
    meeting,
    meetingTitle: meetingData.meetingTitle,
    aiSummary: meetingData.aiSummary,
    summaryRef: meetingData.summaryRef,
  });

  const copyOperations = useCopyOperations({
    meeting,
    transcripts: meetingData.transcripts,
    meetingTitle: meetingData.meetingTitle,
    aiSummary: meetingData.aiSummary,
    summaryRef: meetingData.summaryRef,
  });

  const meetingOperations = useMeetingOperations({
    meeting,
  });

  // A summary that starts or finishes while the meeting is open comes into view, unless the user
  // picked a tab here.
  useEffect(() => {
    const status = summaryGeneration.summaryStatus;
    const previous = previousSummaryStatusRef.current;
    previousSummaryStatusRef.current = status;
    if (previous === null || previous === status || userPickedTabRef.current) return;
    const generating =
      status === 'waiting' || status === 'processing' || status === 'summarizing' || status === 'regenerating';
    if (generating || status === 'completed') setActiveTab('summary');
  }, [summaryGeneration.summaryStatus]);

  // Auto-generate only after the model configuration has settled.
  useEffect(() => {
    if (
      !shouldAutoGenerate
      || summaryGeneration.summaryStatus !== 'idle'
      || isModelConfigLoading
      || meetingData.transcripts.length === 0
      || autoGenerationStartedMeetingIdRef.current === meeting.id
    ) {
      return;
    }

    autoGenerationStartedMeetingIdRef.current = meeting.id;
    console.log(`Auto-generating summary with ${modelConfig.provider}/${modelConfig.model}`);
    onAutoGenerateComplete?.();
    void summaryGeneration.handleGenerateSummary('');
  }, [
    shouldAutoGenerate,
    meeting.id,
    meetingData.transcripts.length,
    isModelConfigLoading,
    modelConfig.provider,
    modelConfig.model,
    summaryGeneration.handleGenerateSummary,
    summaryGeneration.summaryStatus,
    onAutoGenerateComplete,
  ]);

  const segmentCount = totalCount ?? segments?.length ?? meetingData.transcripts.length;
  const durationSeconds = useMemo(
    () => transcriptDuration(segments, hasMore === false),
    [segments, hasMore],
  );

  const selectTab = useCallback((tab: MeetingDetailsTab) => {
    userPickedTabRef.current = true;
    sessionTab = tab;
    setActiveTab(tab);
  }, []);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <MeetingHeader
        meeting={meeting}
        title={meetingData.meetingTitle}
        onTitleChange={setMeetingTitle}
        durationSeconds={durationSeconds}
        segmentCount={segmentCount}
        hasSummary={hasVisibleSummaryContent(meetingData.aiSummary)}
        isSummaryGenerating={['waiting', 'processing', 'summarizing', 'regenerating'].includes(summaryGeneration.summaryStatus)}
        activeTab={activeTab}
        onCopyTranscript={copyOperations.handleCopyTranscript}
        onCopySummary={copyOperations.handleCopySummary}
        onOpenMeetingFolder={meetingOperations.handleOpenMeetingFolder}
        loadExportContent={copyOperations.loadExportContent}
        onRefetchTranscripts={onRefetchTranscripts}
        onFindSpeakers={speakers.modelReady && segmentCount > 0 ? speakers.findSpeakers : undefined}
        isFindingSpeakers={speakers.finding}
        sendTargets={sendTo.targets}
        sendingTo={sendTo.sending}
        onSendTo={(id) => void sendTo.send(id as SendTarget)}
      />
      <MeetingDetailsSplitView
        activeTab={activeTab}
        onTabChange={selectTab}
        transcript={
          <TranscriptPanel
            transcripts={meetingData.transcripts}
            isRecording={isRecording}
            disableAutoScroll={true}
            usePagination={true}
            segments={segments}
            hasMore={hasMore}
            isLoadingMore={isLoadingMore}
            totalCount={totalCount}
            loadedCount={loadedCount}
            onLoadMore={onLoadMore}
            renderSpeaker={renderSpeaker}
            bookmarks={bookmarks}
          />
        }
        summary={
          <SummaryPanel
            meeting={meeting}
            summaryRef={meetingData.summaryRef}
            isSaving={meetingData.isSaving}
            isSummaryDirty={meetingData.isSummaryDirty}
            onSaveAll={meetingData.saveAllChanges}
            aiSummary={meetingData.aiSummary}
            summaryStatus={summaryGeneration.summaryStatus}
            transcripts={meetingData.transcripts}
            modelConfig={modelConfig}
            setModelConfig={setModelConfig}
            onSaveModelConfig={handleSaveModelConfig}
            onGenerateSummary={summaryGeneration.handleGenerateSummary}
            onStopGeneration={summaryGeneration.handleStopGeneration}
            customPrompt={customPrompt}
            onPromptChange={setCustomPrompt}
            onSaveSummary={meetingData.handleSaveSummary}
            onDirtyChange={meetingData.setIsSummaryDirty}
            summaryError={summaryGeneration.summaryError}
            getSummaryStatusMessage={summaryGeneration.getSummaryStatusMessage}
            availableTemplates={templates.availableTemplates}
            selectedTemplate={templates.selectedTemplate}
            onTemplateSelect={templates.handleTemplateSelection}
            isModelConfigLoading={isModelConfigLoading}
            onOpenModelSettings={handleRegisterModalOpen}
          />
        }
      />
    </div>
  );
}
