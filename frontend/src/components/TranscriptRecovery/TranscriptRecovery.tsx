/**
 * TranscriptRecovery
 *
 * Dialog for recovering meetings that were interrupted (app closed or crashed while recording).
 * Lists recoverable meetings from IndexedDB, previews their first segments, and recovers or deletes them.
 */

import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { MeetingMetadata, StoredTranscript } from '@/services/indexedDBService';

interface TranscriptRecoveryProps {
  isOpen: boolean;
  onClose: () => void;
  recoverableMeetings: MeetingMetadata[];
  onRecover: (meetingId: string) => Promise<any>;
  onDelete: (meetingId: string) => Promise<void>;
  onLoadPreview: (meetingId: string) => Promise<StoredTranscript[]>;
}

const PREVIEW_LIMIT = 10;

/** "5 minutes ago", "yesterday", in the user's locale. */
function relativeTime(timestamp: number): string {
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const diffSeconds = Math.round((timestamp - Date.now()) / 1000);
  const abs = Math.abs(diffSeconds);
  if (abs < 60) return rtf.format(diffSeconds, 'second');
  if (abs < 3600) return rtf.format(Math.round(diffSeconds / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diffSeconds / 3600), 'hour');
  return rtf.format(Math.round(diffSeconds / 86400), 'day');
}

const clockFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

/** Wall-clock time of a stored segment, or its recording-relative MM:SS as a fallback. */
function previewTimestamp(transcript: StoredTranscript): string {
  if (!transcript.timestamp) return '--:--';
  const date = new Date(transcript.timestamp);
  if (!isNaN(date.getTime())) return clockFormat.format(date);
  if (transcript.audio_start_time !== undefined) {
    const totalSecs = Math.floor(transcript.audio_start_time);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return '--:--';
}

export function TranscriptRecovery({
  isOpen,
  onClose,
  recoverableMeetings,
  onRecover,
  onDelete,
  onLoadPreview,
}: TranscriptRecoveryProps) {
  const [selectedMeetingId, setSelectedMeetingId] = useState<string | null>(null);
  const [previewTranscripts, setPreviewTranscripts] = useState<StoredTranscript[]>([]);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isRecovering, setIsRecovering] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const busy = isRecovering || isDeleting;

  // Reset selection when the dialog opens.
  useEffect(() => {
    if (isOpen) {
      setSelectedMeetingId(null);
      setPreviewTranscripts([]);
      setConfirmingDelete(false);
      setActionError(null);
    }
  }, [isOpen]);

  // Select the first meeting automatically.
  useEffect(() => {
    if (isOpen && recoverableMeetings.length > 0 && !selectedMeetingId) {
      handleMeetingSelect(recoverableMeetings[0].meetingId);
    }
  }, [isOpen, recoverableMeetings]);

  const handleMeetingSelect = async (meetingId: string) => {
    setSelectedMeetingId(meetingId);
    setConfirmingDelete(false);
    setActionError(null);
    setIsLoadingPreview(true);
    try {
      const transcripts = await onLoadPreview(meetingId);
      setPreviewTranscripts(transcripts.slice(0, PREVIEW_LIMIT));
    } catch (error) {
      console.error('Failed to load preview:', error);
      setPreviewTranscripts([]);
    } finally {
      setIsLoadingPreview(false);
    }
  };

  const handleRecover = async () => {
    if (!selectedMeetingId) return;
    setActionError(null);
    setIsRecovering(true);
    try {
      await onRecover(selectedMeetingId);
      onClose();
    } catch (error) {
      console.error('Recovery failed:', error);
      setActionError("Couldn't recover the meeting. Try again.");
    } finally {
      setIsRecovering(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedMeetingId) return;
    setActionError(null);
    setIsDeleting(true);
    try {
      await onDelete(selectedMeetingId);
      setSelectedMeetingId(null);
      setPreviewTranscripts([]);
      setConfirmingDelete(false);
    } catch (error) {
      console.error('Delete failed:', error);
      setActionError("Couldn't delete the meeting. Try again.");
    } finally {
      setIsDeleting(false);
    }
  };

  const selectedMeeting = recoverableMeetings.find((m) => m.meetingId === selectedMeetingId);
  const count = recoverableMeetings.length;
  const keepOpenWhileBusy = (event: Event) => {
    if (busy) event.preventDefault();
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="flex max-h-[85vh] max-w-[560px] flex-col gap-5"
        showCloseButton={false}
        onEscapeKeyDown={keepOpenWhileBusy}
        onPointerDownOutside={keepOpenWhileBusy}
      >
        <DialogHeader className="pr-0">
          <DialogTitle>Recover interrupted meetings</DialogTitle>
          <DialogDescription>
            {count === 1
              ? 'Swaraloka closed while this meeting was recording. Recover it to keep the transcript.'
              : `Swaraloka closed while ${count} meetings were recording. Recover them to keep their transcripts.`}
          </DialogDescription>
        </DialogHeader>

        {/* Meetings */}
        <ul
          aria-label="Interrupted meetings"
          className="custom-scrollbar grouped-list max-h-56 shrink-0 overflow-y-auto"
        >
          {recoverableMeetings.map((meeting) => {
            const selected = selectedMeetingId === meeting.meetingId;
            const segments = `${meeting.transcriptCount} segment${meeting.transcriptCount !== 1 ? 's' : ''}`;
            return (
              <li key={meeting.meetingId} className="group">
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => handleMeetingSelect(meeting.meetingId)}
                  disabled={busy}
                  className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left group-first:rounded-t-card group-last:rounded-b-card transition-colors duration-150 ease-out hover:bg-fill disabled:pointer-events-none"
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-body font-medium text-ink">{meeting.title || 'Untitled'}</span>
                    <span className="truncate text-footnote tabular-nums text-muted">
                      {relativeTime(meeting.lastUpdated)} · {segments}
                      {meeting.folderPath ? '' : ' · No audio'}
                    </span>
                  </span>
                  <Check
                    aria-hidden="true"
                    className={`size-4 shrink-0 text-ink ${selected ? 'opacity-100' : 'opacity-0'}`}
                  />
                </button>
              </li>
            );
          })}
        </ul>

        {/* Preview of the selected meeting */}
        <section aria-labelledby="recovery-preview-heading" className="flex min-h-0 flex-1 flex-col gap-2">
          <h3 id="recovery-preview-heading" className="text-footnote font-semibold text-ink">
            Preview
          </h3>
          <div className="custom-scrollbar min-h-[7rem] flex-1 overflow-y-auto">
            {!selectedMeeting ? (
              <p className="text-body text-muted">Select a meeting to preview it.</p>
            ) : isLoadingPreview ? (
              <p className="flex items-center gap-2 text-body text-muted">
                <Spinner size={14} />
                Loading…
              </p>
            ) : previewTranscripts.length > 0 ? (
              <div className="flex flex-col gap-2">
                {previewTranscripts.map((transcript, index) => (
                  <div key={index} className="flex items-start">
                    <span className="w-16 shrink-0 pt-0.5 text-small tabular-nums text-muted">
                      {previewTimestamp(transcript)}
                    </span>
                    <p className="min-w-0 flex-1 text-body text-ink">{transcript.text}</p>
                  </div>
                ))}
                {selectedMeeting.transcriptCount > PREVIEW_LIMIT && (
                  <p className="pl-16 text-footnote tabular-nums text-muted">
                    {selectedMeeting.transcriptCount - PREVIEW_LIMIT} more segment
                    {selectedMeeting.transcriptCount - PREVIEW_LIMIT !== 1 ? 's' : ''}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-body text-muted">No transcript to preview.</p>
            )}
          </div>
        </section>

        {actionError && (
          <p role="alert" className="text-body text-rec">
            {actionError}
          </p>
        )}

        {confirmingDelete ? (
          <DialogFooter className="pt-0 sm:justify-between">
            <p className="text-body text-ink">Delete this meeting? You can't undo this.</p>
            <div className="flex items-center justify-end gap-2">
              <Button variant="secondary" onClick={() => setConfirmingDelete(false)} disabled={busy}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={handleDelete} disabled={busy} autoFocus>
                {isDeleting ? 'Deleting…' : 'Delete'}
              </Button>
            </div>
          </DialogFooter>
        ) : (
          <DialogFooter className="pt-0 sm:justify-between">
            <Button
              variant="danger"
              onClick={() => setConfirmingDelete(true)}
              disabled={!selectedMeetingId || busy}
              className="sm:-ml-3"
            >
              Delete
            </Button>
            <div className="flex items-center justify-end gap-2">
              <Button variant="secondary" onClick={onClose} disabled={busy}>
                Not now
              </Button>
              <Button onClick={handleRecover} disabled={!selectedMeetingId || busy}>
                {isRecovering ? 'Recovering…' : 'Recover'}
              </Button>
            </div>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
