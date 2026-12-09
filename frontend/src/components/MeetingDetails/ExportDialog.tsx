import { lazy, Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { SettingsGroup, SettingsRow } from '@/components/molecules/settings-section';
import {
  buildMeetingMarkdown,
  EXPORT_FORMAT_LABELS,
  exportProblem,
  type ExportFormat,
  type ExportTranscriptLine,
} from '@/lib/meeting-export';

const MarkdownContent = lazy(() => import('@/components/AISummary/MarkdownContent'));

const FORMAT_HINTS: Record<ExportFormat, string> = {
  markdown: 'A .md file for notes apps and text editors.',
  docx: 'A .docx file for Word, Pages and Google Docs.',
  pdf: 'Opens the print dialog, where you can save as PDF.',
};

export interface ExportContent {
  summaryMarkdown: string;
  transcript: ExportTranscriptLine[];
}

export interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  date: string | null;
  duration: string | null;
  hasSummary: boolean;
  hasTranscript: boolean;
  /** Loads the full summary and transcript (the page may show only part of the transcript). */
  loadContent: (parts: { summary: boolean; transcript: boolean }) => Promise<ExportContent>;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Waits until the print view has rendered its Markdown (the renderer loads on first use). */
async function printViewReady(timeoutMs = 3000): Promise<boolean> {
  const started = performance.now();
  while (performance.now() - started < timeoutMs) {
    if (document.querySelector('.print-export [data-print-ready]')?.textContent?.trim()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

/** "Export…" from the meeting's More menu: Markdown or Word through a save dialog, PDF through printing. */
export function ExportDialog({
  open,
  onOpenChange,
  title,
  date,
  duration,
  hasSummary,
  hasTranscript,
  loadContent,
}: ExportDialogProps) {
  const [format, setFormat] = useState<ExportFormat>('markdown');
  const [includeSummary, setIncludeSummary] = useState(hasSummary);
  const [includeTranscript, setIncludeTranscript] = useState(hasTranscript);
  const [busy, setBusy] = useState(false);
  const [printMarkdown, setPrintMarkdown] = useState<string | null>(null);

  // Each time the dialog opens, include whatever the meeting has, and drop the last print view.
  // The print view stays until then: the print dialog reads the page after this code has moved on.
  useEffect(() => {
    if (!open) return;
    setIncludeSummary(hasSummary);
    setIncludeTranscript(hasTranscript);
    setPrintMarkdown(null);
  }, [open, hasSummary, hasTranscript]);

  const wantsSummary = includeSummary && hasSummary;
  const wantsTranscript = includeTranscript && hasTranscript;
  const problem = exportProblem(wantsSummary, wantsTranscript);

  const runExport = async () => {
    if (problem || busy) return;
    setBusy(true);
    try {
      const content = await loadContent({ summary: wantsSummary, transcript: wantsTranscript });
      const markdown = buildMeetingMarkdown({
        title,
        date,
        duration,
        summaryMarkdown: wantsSummary ? content.summaryMarkdown : null,
        transcript: wantsTranscript ? content.transcript : null,
      });

      if (format === 'pdf') {
        setPrintMarkdown(markdown);
        onOpenChange(false);
        if (!(await printViewReady())) throw new Error('The page to print did not load.');
        await invoke('api_print_window');
        return;
      }

      const path = await invoke<string | null>('api_export_meeting', { title, markdown, format });
      if (path) {
        onOpenChange(false);
        toast.success('Meeting exported.', { description: path.split(/[\\/]/).pop() });
      }
    } catch (error) {
      console.error('Export failed:', error);
      toast.error("Couldn't export the meeting.", { description: errorText(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
        <DialogContent className="max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Export meeting</DialogTitle>
            <DialogDescription>{FORMAT_HINTS[format]}</DialogDescription>
          </DialogHeader>

          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void runExport();
            }}
          >
            <Segmented
              aria-label="Format"
              fullWidth
              value={format}
              onChange={setFormat}
              options={(Object.keys(EXPORT_FORMAT_LABELS) as ExportFormat[]).map((value) => ({
                value,
                label: EXPORT_FORMAT_LABELS[value],
              }))}
            />

            <SettingsGroup>
              <SettingsRow
                label="Summary"
                htmlFor="export-summary"
                description={hasSummary ? undefined : 'This meeting has no summary yet.'}
                control={
                  <Switch
                    id="export-summary"
                    checked={wantsSummary}
                    disabled={!hasSummary}
                    onCheckedChange={setIncludeSummary}
                  />
                }
              />
              <SettingsRow
                label="Transcript"
                htmlFor="export-transcript"
                description={hasTranscript ? undefined : 'This meeting has no transcript.'}
                control={
                  <Switch
                    id="export-transcript"
                    checked={wantsTranscript}
                    disabled={!hasTranscript}
                    onCheckedChange={setIncludeTranscript}
                  />
                }
              />
            </SettingsGroup>

            {problem && (
              <p role="alert" className="text-footnote text-muted">
                {problem}
              </p>
            )}

            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" disabled={!!problem || busy}>
                {format === 'pdf' ? 'Print…' : 'Save…'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {printMarkdown !== null &&
        createPortal(
          <div className="print-export" aria-hidden="true">
            <Suspense fallback={null}>
              <div data-print-ready>
                <MarkdownContent markdown={printMarkdown} />
              </div>
            </Suspense>
          </div>,
          document.body,
        )}
    </>
  );
}
