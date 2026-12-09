// Builds the Markdown of a meeting export. Markdown is saved as is; the app turns the same text
// into a Word document, and the print view (for PDF) renders it.

export type ExportFormat = 'markdown' | 'docx' | 'pdf';

export const EXPORT_FORMAT_LABELS: Record<ExportFormat, string> = {
  markdown: 'Markdown',
  docx: 'Word',
  pdf: 'PDF',
};

export interface ExportTranscriptLine {
  text: string;
  timestamp?: string;
  audio_start_time?: number;
}

export interface MeetingExportInput {
  title: string;
  /** Already formatted for the reader, for example "9 Dec 2026, 10:00". */
  date?: string | null;
  /** Already formatted, for example "42 min". */
  duration?: string | null;
  /** The summary as Markdown, or nothing to leave it out. */
  summaryMarkdown?: string | null;
  /** The transcript, or nothing to leave it out. */
  transcript?: ExportTranscriptLine[] | null;
}

/** "[04:05]" from the start of the recording, or "[1:02:03]" past an hour. */
export function formatTranscriptTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => n.toString().padStart(2, '0');
  return h > 0 ? `[${h}:${two(m)}:${two(s)}]` : `[${two(m)}:${two(s)}]`;
}

/** Transcript text is plain text: characters Markdown would read as markup are escaped. */
export function escapeMarkdownText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([\\`*_[\]<>|])/g, '\\$1');
}

/**
 * Shifts the summary's headings so its highest heading sits at `topLevel` (## by default, the
 * level of "Transcript"). Headings inside code blocks are left alone.
 */
export function alignHeadings(markdown: string, topLevel = 2): string {
  const lines = markdown.split('\n');
  const levels: (number | null)[] = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const match = !inFence && /^(#{1,6})\s/.exec(line);
    levels.push(match ? match[1].length : null);
  }
  const used = levels.filter((l): l is number => l !== null);
  if (!used.length) return markdown;
  const shift = topLevel - Math.min(...used);
  return lines
    .map((line, i) => {
      const level = levels[i];
      if (level === null || shift === 0) return line;
      const next = Math.min(6, Math.max(1, level + shift));
      return '#'.repeat(next) + line.slice(level);
    })
    .join('\n');
}

/** True when the Markdown starts with a heading of its own. */
function startsWithHeading(markdown: string): boolean {
  return /^#{1,6}\s/.test(markdown.trimStart());
}

function transcriptLine(line: ExportTranscriptLine): string {
  const time =
    typeof line.audio_start_time === 'number' && Number.isFinite(line.audio_start_time)
      ? formatTranscriptTime(line.audio_start_time)
      : line.timestamp?.trim()
        ? `[${line.timestamp.trim()}]`
        : '';
  const text = escapeMarkdownText(line.text);
  return time ? `${time} ${text}` : text;
}

export function buildMeetingMarkdown(input: MeetingExportInput): string {
  const title = input.title.replace(/\s+/g, ' ').trim() || 'Untitled';
  const parts = [`# ${title}`];
  const meta = [input.date, input.duration].filter((v): v is string => !!v?.trim());
  if (meta.length) parts.push(meta.join(' · '));

  const summary = input.summaryMarkdown?.trim();
  if (summary) {
    // A summary that opens with its own heading ("Summary", "Overview"...) needs no extra one.
    if (!startsWithHeading(summary)) parts.push('## Summary');
    parts.push(alignHeadings(summary));
  }

  const lines = (input.transcript ?? []).filter((t) => t.text.trim());
  if (input.transcript) {
    // Two trailing spaces keep each segment on its own line.
    parts.push('## Transcript', lines.length ? lines.map(transcriptLine).join('  \n') : '*No transcript.*');
  }
  return `${parts.join('\n\n')}\n`;
}

/** Why the export can't run yet, or null when it can. */
export function exportProblem(includeSummary: boolean, includeTranscript: boolean): string | null {
  return includeSummary || includeTranscript ? null : 'Choose the summary, the transcript or both.';
}
