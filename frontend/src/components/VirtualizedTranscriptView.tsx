import { useReducer, useRef, startTransition, useEffect, useMemo, memo } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, Bookmark } from 'lucide-react';
import { useAutoScroll } from '@/hooks/useAutoScroll';
import { useTranscriptStreaming } from '@/hooks/useTranscriptStreaming';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { Spinner } from '@/components/ui/spinner';
import { Chip } from '@/components/ui/chip';
import { TranscriptSegmentData } from '@/types';
import { ConfidenceIndicator } from './ConfidenceIndicator';
import { startsTurn } from '@/lib/speakers';
import { markedSegmentIds } from '@/lib/bookmarks';

export interface VirtualizedTranscriptViewProps {
  /** Transcript segments to display */
  segments: TranscriptSegmentData[];
  /** Whether recording is in progress */
  isRecording?: boolean;
  /** Whether recording is paused */
  isPaused?: boolean;
  /** Whether processing/finalizing transcription */
  isProcessing?: boolean;
  /** Whether stopping */
  isStopping?: boolean;
  /** Enable streaming effect for latest segment */
  enableStreaming?: boolean;
  /** Show confidence indicators */
  showConfidence?: boolean;
  /** Completely disable auto-scroll behavior (for meeting details page) */
  disableAutoScroll?: boolean;
  /**
   * Show the sticky "Recording • MM:SS" bar while recording (default true).
   * Home turns it off because the record controls already show the elapsed time.
   */
  showRecordingStatus?: boolean;
  /** Shown when there are no segments and no recording. */
  emptyState?: React.ReactNode;
  /**
   * Text size: 'lg' is 17/26 (the live recorder), 'md' is 15/24 (the meeting view). Default 'md'.
   * Rows always have a 64px timestamp column.
   */
  size?: 'md' | 'lg';
  /** Padding classes for the scroll area (default 'px-4 py-3'). */
  contentClassName?: string;
  /**
   * Renders the speaker's name where a new speaker starts, e.g. as a button to change it.
   * Without it, the name is plain text.
   */
  renderSpeaker?: (segment: TranscriptSegmentData) => React.ReactNode;
  /** Moments marked while recording, in seconds; the line each falls in shows a bookmark. */
  bookmarks?: number[];

  // Pagination props (infinite scroll)
  hasMore?: boolean;
  isLoadingMore?: boolean;
  totalCount?: number;
  loadedCount?: number;
  onLoadMore?: () => void;
}

// Threshold for enabling virtualization (below this, use simple rendering)
const VIRTUALIZATION_THRESHOLD = 10;

/** Seconds as recording-relative time, `[MM:SS]`; `[--:--]` when unknown. */
export function formatRecordingTime(seconds: number | undefined): string {
  if (seconds === undefined) return '[--:--]';
  const totalSeconds = Math.floor(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `[${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}]`;
}

/** Removes filler words for display only (copy and summaries use the raw text). */
function cleanStopWords(text: string): string {
  const stopWords = ['uh', 'um', 'er', 'ah', 'hmm', 'hm', 'eh', 'oh'];
  let cleanedText = text;
  stopWords.forEach((word) => {
    const pattern = new RegExp(`\\b${word}\\b[,\\s]*`, 'gi');
    cleanedText = cleanedText.replace(pattern, ' ');
  });
  return cleanedText.replace(/\s+/g, ' ').trim();
}

/** `MM:SS` (minutes unbounded). */
function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

/** Row timestamp: `MM:SS` without brackets, `--:--` when unknown. */
function formatRowTime(seconds: number | undefined): string {
  return formatRecordingTime(seconds).slice(1, -1);
}

/** Sticky status line shown at the top of the transcript while recording. */
function RecordingStatusLine({ isPaused }: { isPaused: boolean }) {
  const { activeDuration } = useRecordingState();
  const seconds = activeDuration !== null ? Math.floor(activeDuration) : 0;
  return (
    <div className="sticky top-0 z-10 -mx-4 mb-2 flex items-center gap-2 border-b border-border bg-bg px-4 py-2">
      {isPaused ? <Chip>Paused</Chip> : <Chip variant="rec">Recording</Chip>}
      <span className="text-small tabular-nums text-muted">{formatDuration(seconds)}</span>
    </div>
  );
}

const TEXT_SIZE = {
  md: 'text-[15px] leading-6',
  lg: 'text-[17px] leading-[26px]',
} as const;

/** Top padding that lines the 12px timestamp up with the first line of text. */
const TIME_OFFSET = {
  md: 'pt-1',
  lg: 'pt-[5px]',
} as const;

const TranscriptSegment = memo(function TranscriptSegment({
  id,
  timestamp,
  text,
  confidence,
  isStreaming,
  showConfidence,
  size,
  speaker,
  marked = false,
}: {
  id: string;
  timestamp: number;
  text: string;
  confidence?: number;
  isStreaming: boolean;
  showConfidence: boolean;
  size: 'md' | 'lg';
  /** Shown above the text when this line starts a new speaker's turn. */
  speaker?: React.ReactNode;
  /** The user marked a moment during this line. */
  marked?: boolean;
}) {
  const cleaned = cleanStopWords(text);
  const isSilence = !cleaned && text.trim() === '';
  const displayText = cleaned || (isSilence ? 'Silence' : text);

  return (
    <div id={`segment-${id}`} className={`flex items-start ${size === 'lg' ? 'py-2' : 'py-1.5'}`}>
      <div
        className={`flex w-16 shrink-0 items-center gap-1.5 text-small tabular-nums text-muted ${TIME_OFFSET[size]}`}
      >
        <span>{formatRowTime(timestamp)}</span>
        {marked && (
          <>
            <Bookmark className="size-3 shrink-0 fill-current text-ink" aria-hidden="true" />
            <span className="sr-only">Marked moment</span>
          </>
        )}
        {confidence !== undefined && showConfidence && confidence < 0.7 && (
          <ConfidenceIndicator confidence={confidence} showIndicator={showConfidence} />
        )}
      </div>
      <div className="min-w-0 flex-1">
        {speaker ? <div className="mb-0.5 text-small font-semibold text-ink">{speaker}</div> : null}
        <p
          data-streaming={isStreaming || undefined}
          className={`${TEXT_SIZE[size]} ${isSilence ? 'text-muted' : 'text-ink'}`}
        >
          {displayText}
        </p>
      </div>
    </div>
  );
});

export const VirtualizedTranscriptView: React.FC<VirtualizedTranscriptViewProps> = ({
  segments,
  isRecording = false,
  isPaused = false,
  isProcessing = false,
  isStopping = false,
  enableStreaming = false,
  showConfidence = true,
  disableAutoScroll = false,
  showRecordingStatus = true,
  emptyState,
  size = 'md',
  contentClassName = 'px-4 py-3',
  renderSpeaker,
  bookmarks,
  hasMore = false,
  isLoadingMore = false,
  totalCount = 0,
  loadedCount = 0,
  onLoadMore,
}) => {
  // Scroll container shared by the virtualizer and the auto-scroll hook.
  const scrollRef = useRef<HTMLDivElement>(null);
  const loadMoreTriggerRef = useRef<HTMLDivElement>(null);

  // Re-render on virtualizer changes without flushSync.
  const [, rerender] = useReducer((x: number) => x + 1, 0);

  const virtualizer = useVirtualizer({
    count: segments.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 60,
    overscan: 10,
    onChange: () => {
      startTransition(() => {
        rerender();
      });
    },
  });

  const { autoScroll, scrollToBottom } = useAutoScroll({
    scrollRef,
    segments,
    isRecording,
    isPaused,
    virtualizer,
    virtualizationThreshold: VIRTUALIZATION_THRESHOLD,
    disableAutoScroll,
  });

  const { streamingSegmentId, getDisplayText } = useTranscriptStreaming(segments, isRecording, enableStreaming);

  // Opening the view during a recording (for example returning to Home) starts at the latest line.
  useEffect(() => {
    if (disableAutoScroll || !isRecording || segments.length === 0) return;
    const frame = requestAnimationFrame(() => scrollToBottom());
    return () => cancelAnimationFrame(frame);
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Infinite scroll: load more when the trigger comes into view.
  useEffect(() => {
    if (!onLoadMore || !hasMore || isLoadingMore || isRecording || segments.length === 0) return;
    const triggerElement = loadMoreTriggerRef.current;
    if (!triggerElement) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMore && !isLoadingMore) onLoadMore();
      },
      { root: null, rootMargin: '100px', threshold: 0 },
    );
    observer.observe(triggerElement);
    return () => observer.disconnect();
  }, [hasMore, isLoadingMore, onLoadMore, isRecording, segments.length]);

  // Scroll-based fallback for fast scrolling.
  useEffect(() => {
    if (!onLoadMore || !hasMore || isLoadingMore || isRecording) return;
    const scrollElement = scrollRef.current;
    if (!scrollElement) return;

    let ticking = false;
    const handleScroll = () => {
      if (ticking || isLoadingMore || !hasMore) return;
      ticking = true;
      requestAnimationFrame(() => {
        const { scrollTop, scrollHeight, clientHeight } = scrollElement;
        if (scrollHeight - scrollTop - clientHeight < 200 && hasMore && !isLoadingMore) onLoadMore();
        ticking = false;
      });
    };

    scrollElement.addEventListener('scroll', handleScroll, { passive: true });
    return () => scrollElement.removeEventListener('scroll', handleScroll);
  }, [onLoadMore, hasMore, isLoadingMore, isRecording]);

  const useVirtualization = segments.length >= VIRTUALIZATION_THRESHOLD;
  const showListening = !isStopping && isRecording && !isPaused && !isProcessing && segments.length > 0;
  const showJumpToLatest = !disableAutoScroll && isRecording && !autoScroll && segments.length > 0;

  const markedIds = useMemo(
    () => markedSegmentIds(segments, bookmarks ?? [], !hasMore),
    [segments, bookmarks, hasMore],
  );

  const renderSegment = (segment: TranscriptSegmentData, index: number) => {
    const showSpeaker = startsTurn(segments[index - 1]?.speaker, segment.speaker, index === 0);
    return (
      <TranscriptSegment
        id={segment.id}
        timestamp={segment.timestamp}
        text={getDisplayText(segment)}
        confidence={segment.confidence}
        isStreaming={streamingSegmentId === segment.id}
        showConfidence={showConfidence}
        size={size}
        speaker={showSpeaker ? (renderSpeaker ? renderSpeaker(segment) : segment.speaker) : undefined}
        marked={markedIds.has(segment.id)}
      />
    );
  };

  return (
    <div className="relative h-full min-h-0">
      <div ref={scrollRef} className={`custom-scrollbar h-full overflow-y-auto ${contentClassName}`}>
        {isRecording && showRecordingStatus && <RecordingStatusLine isPaused={isPaused} />}

        {segments.length === 0 ? (
          isRecording ? (
            <div className="flex items-start" role="status">
              <span className="w-16 shrink-0" aria-hidden="true" />
              <p className={`${TEXT_SIZE[size]} text-muted`}>{isPaused ? 'Paused' : 'Listening…'}</p>
            </div>
          ) : (
            <div className="flex flex-col items-center px-6 py-10 text-center" role="status">
              {emptyState ?? <p className="text-body text-muted">No transcript yet.</p>}
            </div>
          )
        ) : useVirtualization ? (
          <div style={{ height: virtualizer.getTotalSize(), width: '100%', position: 'relative' }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const segment = segments[virtualRow.index];
              return (
                <div
                  key={segment.id}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  {renderSegment(segment, virtualRow.index)}
                </div>
              );
            })}
          </div>
        ) : (
          <div>
            {segments.map((segment, index) => (
              <div key={segment.id}>{renderSegment(segment, index)}</div>
            ))}
          </div>
        )}

        {/* Infinite scroll trigger and loading indicator */}
        {(hasMore || isLoadingMore) && !isRecording && segments.length > 0 && (
          <div ref={loadMoreTriggerRef} className="mt-2 flex items-center justify-center py-4">
            {isLoadingMore ? (
              <span className="flex items-center gap-2 text-small text-muted">
                <Spinner size={14} />
                Loading…
              </span>
            ) : hasMore && totalCount > 0 ? (
              <span className="text-small text-muted">
                <span className="tabular-nums">
                  {loadedCount} of {totalCount} segments
                </span>
              </span>
            ) : null}
          </div>
        )}

        {showListening && (
          <div className="flex items-start pt-1 text-small text-muted" role="status">
            <span className="w-16 shrink-0" aria-hidden="true" />
            Listening…
          </div>
        )}
      </div>

      {showJumpToLatest && (
        <button
          type="button"
          onClick={scrollToBottom}
          className="surface-raised absolute bottom-3 left-1/2 inline-flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full px-3 text-footnote font-medium text-ink transition-colors duration-150 ease-out hover:bg-subtle"
        >
          <ArrowDown className="size-3.5" aria-hidden="true" />
          Jump to latest
        </button>
      )}
    </div>
  );
};
