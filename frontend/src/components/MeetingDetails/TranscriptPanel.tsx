import { useMemo } from 'react';
import { liveSpeakerName } from '@/lib/speakers';
import type { Transcript, TranscriptSegmentData } from '@/types';
import { VirtualizedTranscriptView } from '@/components/VirtualizedTranscriptView';
import { useConfig } from '@/contexts/ConfigContext';

interface TranscriptPanelProps {
  transcripts: Transcript[];
  isRecording: boolean;
  disableAutoScroll?: boolean;

  // Optional pagination props (when using virtualization)
  usePagination?: boolean;
  segments?: TranscriptSegmentData[];
  hasMore?: boolean;
  isLoadingMore?: boolean;
  totalCount?: number;
  loadedCount?: number;
  onLoadMore?: () => void;
  /** Renders a speaker's name, e.g. as a button to change it. */
  renderSpeaker?: (segment: TranscriptSegmentData) => React.ReactNode;
  /** Moments marked while recording, in seconds. */
  bookmarks?: number[];
}

/** The Transcript tab: the saved transcript in one readable column (the header shows the count). */
export function TranscriptPanel({
  transcripts,
  isRecording,
  disableAutoScroll = false,
  usePagination = false,
  segments,
  hasMore,
  isLoadingMore,
  totalCount,
  loadedCount,
  onLoadMore,
  renderSpeaker,
  bookmarks,
}: TranscriptPanelProps) {
  const { showConfidenceIndicator } = useConfig();

  // Convert transcripts to segments when the paginated segments are not supplied.
  const convertedSegments = useMemo<TranscriptSegmentData[]>(() => {
    if (usePagination && segments) {
      return segments;
    }
    return transcripts.map((t) => ({
      id: t.id,
      timestamp: t.audio_start_time ?? 0,
      endTime: t.audio_end_time,
      text: t.text,
      confidence: t.confidence,
      speaker: t.speaker_name ?? liveSpeakerName(t.speaker),
      speakerId: t.speaker_id,
      speakerGroup: t.speaker_group,
    }));
  }, [transcripts, usePagination, segments]);

  return (
    // The transcript view pads its rows by 16px; 16px more here lines the text up with the header.
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col px-2 pt-2 min-[1000px]:px-4">
      <div className="mx-auto h-full min-h-0 w-full max-w-[792px] flex-1">
        <VirtualizedTranscriptView
          segments={convertedSegments}
          isRecording={isRecording}
          isPaused={false}
          isProcessing={false}
          isStopping={false}
          enableStreaming={false}
          renderSpeaker={renderSpeaker}
          bookmarks={bookmarks}
          showConfidence={showConfidenceIndicator}
          disableAutoScroll={disableAutoScroll}
          hasMore={hasMore}
          isLoadingMore={isLoadingMore}
          totalCount={totalCount}
          loadedCount={loadedCount}
          onLoadMore={onLoadMore}
          emptyState={
            <>
              <p className="text-headline text-ink">No transcript</p>
              <p className="mt-1 text-body text-muted">Nothing was transcribed in this recording.</p>
            </>
          }
        />
      </div>
    </div>
  );
}
