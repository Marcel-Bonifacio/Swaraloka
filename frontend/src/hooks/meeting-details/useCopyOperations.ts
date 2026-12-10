import { useCallback, RefObject } from 'react';
import { transcriptLine } from '@/lib/speakers';
import type { MeetingSummary, Transcript } from '@/types';
import type { SummaryViewRef } from '@/components/AISummary/SummaryView';
import { toast } from 'sonner';
import { invoke as invokeTauri } from '@tauri-apps/api/core';
import { hasVisibleSummaryContent } from '@/lib/summary-content';
import { summaryToMarkdown } from '@/lib/summary-markdown';

interface UseCopyOperationsProps {
  meeting: any;
  transcripts: Transcript[];
  meetingTitle: string;
  aiSummary: MeetingSummary | null;
  summaryRef: RefObject<SummaryViewRef>;
}

export function useCopyOperations({
  meeting,
  transcripts,
  meetingTitle,
  aiSummary,
  summaryRef,
}: UseCopyOperationsProps) {

  // Loads ALL transcripts (not just the loaded pages). Throws when loading fails.
  const loadAllTranscripts = useCallback(async (meetingId: string): Promise<Transcript[]> => {
    const firstPage = (await invokeTauri('api_get_meeting_transcripts', {
      meetingId,
      limit: 1,
      offset: 0,
    })) as { transcripts: Transcript[]; total_count: number; has_more: boolean };
    if (firstPage.total_count === 0) return [];
    const allData = (await invokeTauri('api_get_meeting_transcripts', {
      meetingId,
      limit: firstPage.total_count,
      offset: 0,
    })) as { transcripts: Transcript[]; total_count: number; has_more: boolean };
    return allData.transcripts;
  }, []);

  // Helper function to fetch ALL transcripts for copying (not just paginated data)
  const fetchAllTranscripts = useCallback(async (meetingId: string): Promise<Transcript[]> => {
    try {
      console.log('📊 Fetching all transcripts for copying:', meetingId);

      // First, get total count by fetching first page
      const firstPage = await invokeTauri('api_get_meeting_transcripts', {
        meetingId,
        limit: 1,
        offset: 0,
      }) as { transcripts: Transcript[]; total_count: number; has_more: boolean };

      const totalCount = firstPage.total_count;
      console.log(`📊 Total transcripts in database: ${totalCount}`);

      if (totalCount === 0) {
        return [];
      }

      // Fetch all transcripts in one call
      const allData = await invokeTauri('api_get_meeting_transcripts', {
        meetingId,
        limit: totalCount,
        offset: 0,
      }) as { transcripts: Transcript[]; total_count: number; has_more: boolean };

      console.log(`✅ Fetched ${allData.transcripts.length} transcripts from database for copying`);
      return allData.transcripts;
    } catch (error) {
      console.error('❌ Error fetching all transcripts:', error);
      toast.error("Couldn't load the transcript.");
      return [];
    }
  }, []);

  // Copy transcript to clipboard
  const handleCopyTranscript = useCallback(async () => {
    // CHANGE: Fetch ALL transcripts from database, not from pagination state
    console.log('📊 Fetching all transcripts for copying...');
    const allTranscripts = await fetchAllTranscripts(meeting.id);

    if (!allTranscripts.length) {
      const error_msg = "There's no transcript to copy.";
      console.log(error_msg);
      toast.error(error_msg);
      return;
    }

    console.log(`✅ Copying ${allTranscripts.length} transcripts to clipboard`);

    // Format timestamps as recording-relative [MM:SS] instead of wall-clock time
    const formatTime = (seconds: number | undefined, fallbackTimestamp: string): string => {
      if (seconds === undefined) {
        // For old transcripts without audio_start_time, use wall-clock time
        return fallbackTimestamp;
      }
      const totalSecs = Math.floor(seconds);
      const mins = Math.floor(totalSecs / 60);
      const secs = totalSecs % 60;
      return `[${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}]`;
    };

    const header = `# ${meetingTitle ?? meeting.title}\n\n`;
    const date = `${new Date(meeting.created_at).toLocaleDateString()}\n\n`;
    const fullTranscript = allTranscripts
      .map(t => `${transcriptLine(formatTime(t.audio_start_time, t.timestamp), t.text, t.speaker_name)}  `)
      .join('\n');

    try {
      await navigator.clipboard.writeText(header + date + fullTranscript);
      toast.success('Transcript copied.');
    } catch (error) {
      console.error('Failed to copy transcript:', error);
      toast.error("Couldn't copy the transcript.");
    }
  }, [meeting, meetingTitle, fetchAllTranscripts]);

  // The summary as Markdown: what the summary view shows (unsaved edits included), else the stored one.
  const currentSummaryMarkdown = useCallback(async (): Promise<string> => {
    let markdown = '';
    if (summaryRef.current?.getMarkdown) {
      markdown = await summaryRef.current.getMarkdown();
    }
    if (!markdown.trim() && aiSummary) {
      markdown = summaryToMarkdown(aiSummary);
    }
    return markdown;
  }, [aiSummary, summaryRef]);

  // What Export needs: the whole transcript (not only the loaded pages) and/or the summary.
  // Errors reach the caller, so a failed load never exports an empty transcript.
  const loadExportContent = useCallback(
    async (parts: { summary: boolean; transcript: boolean }) => {
      const [transcript, summaryMarkdown] = await Promise.all([
        parts.transcript ? loadAllTranscripts(meeting.id) : Promise.resolve([]),
        parts.summary && hasVisibleSummaryContent(aiSummary) ? currentSummaryMarkdown() : Promise.resolve(''),
      ]);
      return { transcript, summaryMarkdown };
    },
    [meeting.id, aiSummary, loadAllTranscripts, currentSummaryMarkdown],
  );

  // Copy summary to clipboard
  const handleCopySummary = useCallback(async () => {
    if (!hasVisibleSummaryContent(aiSummary)) {
      toast.error("There's no summary to copy.");
      return;
    }
    try {
      const summaryMarkdown = await currentSummaryMarkdown();

      // If still no summary content, show message
      if (!summaryMarkdown.trim()) {
        console.error('No summary content available to copy');
        toast.error("There's no summary to copy.");
        return;
      }

      // Build metadata header
      const header = `# ${meetingTitle}\n\n`;
      const metadata = `**Date:** ${new Date(meeting.created_at).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      })}\n**Copied on:** ${new Date().toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      })}\n\n---\n\n`;

      const fullMarkdown = header + metadata + summaryMarkdown;
      await navigator.clipboard.writeText(fullMarkdown);

      console.log('✅ Successfully copied to clipboard!');
      toast.success('Summary copied.');
    } catch (error) {
      console.error('Failed to copy summary:', error);
      toast.error("Couldn't copy the summary.");
    }
  }, [aiSummary, meetingTitle, meeting, currentSummaryMarkdown]);

  return {
    handleCopyTranscript,
    handleCopySummary,
    loadExportContent,
  };
}
