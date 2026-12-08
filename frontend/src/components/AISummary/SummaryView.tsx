// Shows a summary as rendered markdown and lets the user edit its markdown source.
// Every stored format (generated markdown, BlockNote JSON, legacy sections) is read through
// summaryToMarkdown; an edit is saved as markdown (format A) via buildSummarySavePayload.
// The Edit / Done / Cancel buttons live in the summary toolbar (SummaryPanel), which drives
// `editing` and uses the ref to discard or check unsaved edits.
import {
  forwardRef,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { MeetingSummary, SummaryDataResponse } from '@/types';
import { Spinner } from '@/components/ui/spinner';
import {
  buildSummarySavePayload,
  summaryToMarkdown,
  validateSummaryMarkdown,
} from '@/lib/summary-markdown';

const MarkdownContent = lazy(() => import('./MarkdownContent'));
const SummaryEditor = lazy(() => import('./SummaryEditor'));

export interface SummaryViewRef {
  /** Saves the edited markdown through `onSave`. Returns the saved object, or null when nothing changed. */
  saveSummary: () => Promise<SummaryDataResponse | null>;
  /** The markdown currently shown or being edited (unsaved edits included). */
  getMarkdown: () => Promise<string>;
  /** Drops unsaved edits and shows the saved summary again. */
  discardChanges: () => void;
  /** True while there are unsaved edits (read live, also right after a save resolves). */
  readonly isDirty: boolean;
}

export interface SummaryViewProps {
  summaryData: MeetingSummary | null;
  /** Persists a summary object (api_save_meeting_summary). */
  onSave: (summary: MeetingSummary) => Promise<void>;
  onDirtyChange?: (isDirty: boolean) => void;
  /** Runs the page's save flow (toasts, saving state). Cmd/Ctrl+S in the editor calls it. */
  onRequestSave: () => void | Promise<void>;
  /** Show the markdown editor instead of the rendered summary. */
  editing?: boolean;
  /** Shown under the content. */
  footer?: ReactNode;
}

function Loading({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 py-6 text-body text-muted">
      <Spinner size={14} /> {label}
    </div>
  );
}

export const SummaryView = forwardRef<SummaryViewRef, SummaryViewProps>(function SummaryView(
  { summaryData, onSave, onDirtyChange, onRequestSave, editing = false, footer },
  ref,
) {
  const baseMarkdown = useMemo(() => summaryToMarkdown(summaryData), [summaryData]);
  const [draft, setDraftState] = useState<string | null>(null);
  const markdown = draft ?? baseMarkdown;
  const isDirty = draft !== null && draft !== baseMarkdown;

  // Live copies for the ref, so a caller can check the state right after awaiting a save.
  const draftRef = useRef<string | null>(null);
  const baseRef = useRef(baseMarkdown);
  baseRef.current = baseMarkdown;
  const setDraft = useCallback((value: string | null) => {
    draftRef.current = value;
    setDraftState(value);
  }, []);

  // A new summary (generated, reloaded or just saved) replaces any edit in progress.
  useEffect(() => {
    setDraft(null);
  }, [summaryData, setDraft]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // Unsaved edits go away with the view (for example while a new summary is generated).
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  useEffect(() => () => onDirtyChangeRef.current?.(false), []);

  useImperativeHandle(
    ref,
    () => ({
      get isDirty() {
        return draftRef.current !== null && draftRef.current !== baseRef.current;
      },
      getMarkdown: async () => markdown,
      discardChanges: () => setDraft(null),
      saveSummary: async () => {
        if (!isDirty || draft === null) return null;
        const validation = validateSummaryMarkdown(draft);
        if (!validation.ok) {
          throw new Error(validation.message);
        }
        const payload = buildSummarySavePayload(summaryData, draft);
        await onSave(payload);
        setDraft(null);
        return payload;
      },
    }),
    [isDirty, draft, markdown, summaryData, onSave, setDraft],
  );

  if (editing) {
    return (
      <div className="flex min-h-0 flex-1 flex-col px-6 pb-6 pt-4 min-[1000px]:px-8">
        <div className="mx-auto flex min-h-0 w-full max-w-[760px] flex-1 flex-col">
          <Suspense fallback={<Loading label="Loading editor…" />}>
            <SummaryEditor value={markdown} onChange={setDraft} onRequestSave={() => void onRequestSave()} />
          </Suspense>
          {footer}
        </div>
      </div>
    );
  }

  return (
    <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-6 min-[1000px]:px-8">
      <article className="mx-auto w-full max-w-[760px] pb-12 pt-5">
        <Suspense fallback={<Loading label="Loading summary…" />}>
          <MarkdownContent markdown={markdown} />
        </Suspense>
        {footer}
      </article>
    </div>
  );
});

export default SummaryView;
