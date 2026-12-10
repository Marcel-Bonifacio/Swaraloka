import { useCallback, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { AlignLeft, CalendarDays, ChevronRight, Clock, Copy } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { MenuItem, MenuSeparator, MoreMenu } from '@/components/ui/menu';
import { EditableTitle } from '@/components/EditableTitle';
import { useSidebar, type CurrentMeeting } from '@/components/Sidebar/SidebarProvider';
import { useConfig } from '@/contexts/ConfigContext';
import { usePlatform } from '@/hooks/usePlatform';
import { useRouter } from '@/lib/navigation';
import { RetranscribeDialog } from './RetranscribeDialog';
import { ExportDialog, type ExportContent } from './ExportDialog';

const INTRO_MEETING: CurrentMeeting = { id: 'intro-call', title: '+ New Call' };

/** "8 Dec 2026, 21:47" in the user's locale (no seconds). */
export function formatMeetingDate(value: string | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatDuration(seconds: number | null | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.round(seconds);
  if (total < 60) return `${total} sec`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export interface MeetingHeaderProps {
  meeting: { id: string; created_at: string; folder_path?: string | null };
  title: string;
  /** Called after the backend accepted a new title. */
  onTitleChange: (title: string) => void;
  durationSeconds?: number | null;
  segmentCount?: number;
  hasSummary: boolean;
  /** True while a summary is being generated or regenerated (copying would give the old one). */
  isSummaryGenerating?: boolean;
  /** The tab on show: the Copy button copies its content. */
  activeTab?: 'summary' | 'transcript';
  onCopyTranscript: () => void;
  onCopySummary: () => void;
  onOpenMeetingFolder: () => Promise<void>;
  onRefetchTranscripts?: () => Promise<void>;
  /** Groups the meeting's lines by voice. Missing when the voice model isn't downloaded. */
  onFindSpeakers?: () => void;
  isFindingSpeakers?: boolean;
  /** Loads the full summary and transcript for Export. */
  loadExportContent: (parts: { summary: boolean; transcript: boolean }) => Promise<ExportContent>;
  /** Places to send the meeting to (connected Google and Microsoft accounts). */
  sendTargets?: { id: string; label: string }[];
  /** The target being sent to, if any. */
  sendingTo?: string | null;
  onSendTo?: (id: string) => void;
}

/**
 * Meeting view header: breadcrumb "Meetings › Title" with the More menu, the editable title, one
 * quiet meta line, and a Copy button for the current tab.
 */
export function MeetingHeader({
  meeting,
  title,
  onTitleChange,
  durationSeconds,
  segmentCount = 0,
  hasSummary,
  isSummaryGenerating = false,
  activeTab = 'transcript',
  onCopyTranscript,
  onCopySummary,
  onOpenMeetingFolder,
  onRefetchTranscripts,
  onFindSpeakers,
  isFindingSpeakers = false,
  loadExportContent,
  sendTargets = [],
  sendingTo = null,
  onSendTo,
}: MeetingHeaderProps) {
  const router = useRouter();
  const platform = usePlatform();
  const { betaFeatures } = useConfig();
  const { meetings, setMeetings, setCurrentMeeting, stopSummaryPolling } = useSidebar();
  const [showRetranscribe, setShowRetranscribe] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const canRetranscribe = betaFeatures.importAndRetranscribe && !!meeting.id && !!meeting.folder_path;
  const date = formatMeetingDate(meeting.created_at);
  const duration = formatDuration(durationSeconds);
  const shownTitle = title.trim() || 'Untitled';
  const folderLabel =
    platform === 'macos' ? 'Show in Finder' : platform === 'windows' ? 'Show in Explorer' : 'Show recording folder';

  const canCopyTranscript = segmentCount > 0;
  const canCopySummary = hasSummary && !isSummaryGenerating;
  const copyingSummary = activeTab === 'summary';
  const canCopy = copyingSummary ? canCopySummary : canCopyTranscript;
  const copyLabel = copyingSummary ? 'Copy summary' : 'Copy transcript';

  const saveTitle = useCallback(async (rawTitle: string) => {
    const newTitle = rawTitle.trim();
    if (!newTitle) {
      toast.error("The title can't be empty.");
      return false;
    }
    try {
      await invoke('api_save_meeting_title', { meetingId: meeting.id, title: newTitle });
      setMeetings(meetings.map((m) => (m.id === meeting.id ? { ...m, title: newTitle } : m)));
      setCurrentMeeting({ id: meeting.id, title: newTitle });
      onTitleChange(newTitle);
      return true;
    } catch (error) {
      console.error('Failed to update meeting title:', error);
      toast.error("Couldn't rename the meeting.", {
        description: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }, [meeting.id, meetings, setMeetings, setCurrentMeeting, onTitleChange]);

  const deleteMeeting = async () => {
    setDeleting(true);
    try {
      await invoke('api_delete_meeting', { meetingId: meeting.id });
      stopSummaryPolling(meeting.id);
      setMeetings(meetings.filter((m) => m.id !== meeting.id));
      setConfirmDelete(false);
      setCurrentMeeting(INTRO_MEETING);
      router.push('/');
    } catch (error) {
      console.error('Failed to delete meeting:', error);
      toast.error("Couldn't delete the meeting.", {
        description: error instanceof Error ? error.message : String(error),
      });
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <header className="shrink-0 px-6 pt-5 min-[1000px]:px-8 min-[1000px]:pt-6">
      <div className="mx-auto w-full max-w-[760px]">
        <div className="flex min-w-0 items-center gap-2">
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center">
            <ol className="flex min-w-0 items-center gap-1 text-body">
              <li className="shrink-0">
                <button
                  type="button"
                  onClick={() => router.push('/')}
                  className="rounded-sm text-muted transition-colors duration-150 ease-out hover:text-ink"
                >
                  Meetings
                </button>
              </li>
              <li aria-hidden="true" className="shrink-0 text-muted">
                <ChevronRight className="size-3.5" />
              </li>
              <li className="min-w-0">
                <span aria-current="page" className="block truncate font-medium text-ink" title={shownTitle}>
                  {shownTitle}
                </span>
              </li>
            </ol>
          </nav>

          <MoreMenu size="sm" align="start" aria-label="Meeting actions">
            <MenuItem onSelect={onCopyTranscript} disabled={!canCopyTranscript}>
              Copy transcript
            </MenuItem>
            <MenuItem onSelect={onCopySummary} disabled={!canCopySummary}>
              Copy summary
            </MenuItem>
            <MenuItem onSelect={() => setShowExport(true)} disabled={!canCopyTranscript && !canCopySummary}>
              Export…
            </MenuItem>
            {sendTargets.length > 0 && <MenuSeparator />}
            {sendTargets.map((target) => (
              <MenuItem key={target.id} onSelect={() => onSendTo?.(target.id)} disabled={sendingTo !== null}>
                {sendingTo === target.id ? `Sending to ${target.label}…` : `Send to ${target.label}`}
              </MenuItem>
            ))}
            {sendTargets.length > 0 && <MenuSeparator />}
            <MenuItem onSelect={() => void onOpenMeetingFolder()}>{folderLabel}</MenuItem>
            {onFindSpeakers && (
              <MenuItem onSelect={onFindSpeakers} disabled={isFindingSpeakers}>
                Find speakers
              </MenuItem>
            )}
            {canRetranscribe && <MenuItem onSelect={() => setShowRetranscribe(true)}>Re-transcribe…</MenuItem>}
            <MenuSeparator />
            <MenuItem destructive onSelect={() => setConfirmDelete(true)}>
              Delete meeting…
            </MenuItem>
          </MoreMenu>

          <IconButton
            label={copyLabel}
            title={
              canCopy
                ? copyLabel
                : copyingSummary
                  ? isSummaryGenerating
                    ? 'Available when the summary is ready'
                    : 'No summary to copy'
                  : 'No transcript to copy'
            }
            size="sm"
            className="ml-auto text-muted hover:text-ink"
            onClick={copyingSummary ? onCopySummary : onCopyTranscript}
            disabled={!canCopy}
          >
            <Copy aria-hidden="true" />
          </IconButton>
        </div>

        <EditableTitle title={title} onSave={saveTitle} className="mt-3" />

        <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-footnote tabular-nums text-muted">
          {date && (
            <span className="inline-flex items-center gap-1.5">
              <CalendarDays className="size-3.5" aria-hidden="true" />
              <time dateTime={meeting.created_at}>{date}</time>
            </span>
          )}
          {duration && (
            <span className="inline-flex items-center gap-1.5">
              <Clock className="size-3.5" aria-hidden="true" />
              <span>
                <span className="sr-only">Duration </span>
                {duration}
              </span>
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <AlignLeft className="size-3.5" aria-hidden="true" />
            {segmentCount === 1 ? '1 segment' : `${segmentCount} segments`}
          </span>
        </p>
      </div>

      {canRetranscribe && (
        <RetranscribeDialog
          open={showRetranscribe}
          onOpenChange={setShowRetranscribe}
          meetingId={meeting.id}
          meetingFolderPath={meeting.folder_path ?? null}
          onComplete={() => {
            void onRefetchTranscripts?.();
          }}
        />
      )}

      <ExportDialog
        open={showExport}
        onOpenChange={setShowExport}
        title={shownTitle}
        date={date}
        duration={duration}
        hasSummary={canCopySummary}
        hasTranscript={canCopyTranscript}
        loadContent={loadExportContent}
      />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete “${shownTitle}”?`}
        description="The transcript and summary will be deleted. The recording folder stays on this computer. You can't undo this."
        confirmLabel="Delete"
        tone="danger"
        busy={deleting}
        onConfirm={deleteMeeting}
      />
    </header>
  );
}
