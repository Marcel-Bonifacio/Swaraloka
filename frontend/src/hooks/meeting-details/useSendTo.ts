import { useCallback, useEffect, useState, type RefObject } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import type { MeetingSummary, Transcript } from '@/types';
import type { SummaryViewRef } from '@/components/AISummary/SummaryView';
import { summaryToMarkdown } from '@/lib/summary-markdown';
import { markdownToHtml, meetingMarkdown, transcriptRows, type AccountStatus, type Provider } from '@/lib/accounts';

export type SendTarget = 'google-doc' | 'google-sheet';

export const SEND_TARGETS: { id: SendTarget; provider: Provider; label: string; done: string }[] = [
  { id: 'google-doc', provider: 'google', label: 'Google Docs', done: 'Saved to Google Docs.' },
  { id: 'google-sheet', provider: 'google', label: 'Google Sheets', done: 'Transcript saved to Google Sheets.' },
];

interface Props {
  meeting: { id: string; created_at: string };
  meetingTitle: string;
  aiSummary: MeetingSummary | null;
  summaryRef: RefObject<SummaryViewRef>;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Sends a meeting to Google Docs or Google Sheets, when a Google account is connected. */
export function useSendTo({ meeting, meetingTitle, aiSummary, summaryRef }: Props) {
  const [connected, setConnected] = useState<Provider[]>([]);
  const [sending, setSending] = useState<SendTarget | null>(null);

  useEffect(() => {
    invoke<AccountStatus[]>('api_accounts_status')
      .then((list) => setConnected(list.filter((a) => a.connected).map((a) => a.provider)))
      .catch(() => setConnected([]));
  }, []);

  const send = useCallback(
    async (target: SendTarget) => {
      setSending(target);
      const title = meetingTitle.trim() || 'Untitled';
      try {
        const page = await invoke<{ transcripts: Transcript[] }>('api_get_meeting_transcripts', {
          meetingId: meeting.id,
          limit: 100_000,
          offset: 0,
        });
        const transcript = page.transcripts;
        let url: string | null;
        if (target === 'google-sheet') {
          if (!transcript.length) throw new Error("There's no transcript to send.");
          ({ url } = await invoke<{ url: string | null }>('api_send_to_google_sheet', {
            title,
            sheet: 'Transcript',
            rows: transcriptRows(transcript),
          }));
        } else {
          let summaryMarkdown = (await summaryRef.current?.getMarkdown?.()) ?? '';
          if (!summaryMarkdown.trim() && aiSummary) summaryMarkdown = summaryToMarkdown(aiSummary);
          const html = await markdownToHtml(
            meetingMarkdown({
              title,
              dateLabel: meeting.created_at ? dateFormat.format(new Date(meeting.created_at)) : undefined,
              summaryMarkdown,
              transcript,
            }),
          );
          ({ url } = await invoke<{ url: string | null }>('api_send_to_google_doc', { title, html }));
        }
        const done = SEND_TARGETS.find((t) => t.id === target)!.done;
        toast.success(
          done,
          url ? { action: { label: 'Open', onClick: () => void invoke('api_open_web_link', { url }) } } : {},
        );
      } catch (error) {
        const message = typeof error === 'string' ? error : error instanceof Error ? error.message : undefined;
        toast.error("Couldn't send the meeting.", { description: message });
      } finally {
        setSending(null);
      }
    },
    [meeting.id, meeting.created_at, meetingTitle, aiSummary, summaryRef],
  );

  return {
    targets: SEND_TARGETS.filter((t) => connected.includes(t.provider)),
    sending,
    send,
  };
}
