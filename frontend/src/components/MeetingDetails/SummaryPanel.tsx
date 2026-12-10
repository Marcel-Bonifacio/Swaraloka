import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { toast } from 'sonner';
import { Check, ChevronDown } from 'lucide-react';
import type { MeetingSummary, Transcript } from '@/types';
import type { ModelConfig } from '@/components/ModelSettingsModal';
import { SummaryView, type SummaryViewRef } from '@/components/AISummary/SummaryView';
import { EmptyStateSummary } from '@/components/EmptyStateSummary';
import { LanguagePickerPopover } from '@/components/LanguagePickerPopover';
import { Button, textLinkClasses } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Progress } from '@/components/ui/progress';
import { Textarea } from '@/components/ui/input';
import { Menu, MenuItem } from '@/components/ui/menu';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

// Model settings (providers, Ollama, built-in models) load the first time the dialog opens.
const ModelSettingsModal = lazy(() =>
  import('@/components/ModelSettingsModal').then((m) => ({ default: m.ModelSettingsModal })),
);
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useRecentLanguages } from '@/hooks/useRecentLanguages';
import { labelForCode } from '@/lib/summary-languages';
import {
  readMeetingSummaryLanguage,
  saveMeetingSummaryLanguage,
  type SummaryLanguageStorage,
} from '@/lib/summary-language-preferences';
import { hasVisibleSummaryContent } from '@/lib/summary-content';

type SummaryStatus = 'idle' | 'waiting' | 'processing' | 'summarizing' | 'regenerating' | 'completed' | 'error';

const PROVIDER_LABELS: Record<string, string> = {
  ollama: 'Ollama',
  groq: 'Groq',
  claude: 'Anthropic',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  'builtin-ai': 'Built-in',
  'custom-openai': 'OpenAI-compatible server',
};

interface SummaryPanelProps {
  meeting: {
    id: string;
    title: string;
    created_at: string;
  };
  isSummaryDirty: boolean;
  summaryRef: RefObject<SummaryViewRef>;
  isSaving: boolean;
  onSaveAll: () => Promise<void>;
  aiSummary: MeetingSummary | null;
  summaryStatus: SummaryStatus;
  transcripts: Transcript[];
  modelConfig: ModelConfig;
  setModelConfig: (config: ModelConfig | ((prev: ModelConfig) => ModelConfig)) => void;
  onSaveModelConfig: (config?: ModelConfig) => Promise<void>;
  onGenerateSummary: (customPrompt: string) => Promise<void>;
  onStopGeneration: () => void;
  /** Optional notes sent with the transcript ("Add notes"). Not saved. */
  customPrompt: string;
  onPromptChange?: (value: string) => void;
  onSaveSummary: (summary: MeetingSummary) => Promise<void>;
  onDirtyChange: (isDirty: boolean) => void;
  summaryError: string | null;
  getSummaryStatusMessage: (status: SummaryStatus) => string;
  availableTemplates: Array<{ id: string; name: string; description: string }>;
  selectedTemplate: string;
  onTemplateSelect: (templateId: string, templateName: string) => void;
  isModelConfigLoading?: boolean;
  /** Receives a function that opens the summary model dialog (used by generation errors). */
  onOpenModelSettings?: (openFn: () => void) => void;
}

/** Per-meeting summary language: optimistic selection, latest-request-wins save queue, rollback on failure. */
function useMeetingSummaryLanguage(meetingId: string) {
  const [summaryLang, setSummaryLang] = useState<string | null>(null);
  const [summaryLangStorage, setSummaryLangStorage] = useState<SummaryLanguageStorage>('metadata');
  const languageLoadVersionRef = useRef(0);
  const activeMeetingIdRef = useRef(meetingId);
  const languageSaveVersionRef = useRef(0);
  const languageSaveLoopRunningRef = useRef(false);
  const latestLanguageSaveRequestRef = useRef<{
    version: number;
    meetingId: string;
    language: string | null;
    rollback: { language: string | null; storage: SummaryLanguageStorage };
  } | null>(null);
  activeMeetingIdRef.current = meetingId;
  const { addRecent } = useRecentLanguages();

  useEffect(() => {
    let cancelled = false;
    const loadVersion = languageLoadVersionRef.current + 1;
    languageLoadVersionRef.current = loadVersion;

    const loadSummaryLanguage = async () => {
      try {
        const stored = await readMeetingSummaryLanguage(meetingId);
        if (!cancelled && languageLoadVersionRef.current === loadVersion) {
          setSummaryLang(stored.language);
          setSummaryLangStorage(stored.storage);
        }
      } catch (err) {
        console.error('Failed to load summary language:', err);
        toast.warning("Couldn't load the saved summary language.", {
          description: 'Using auto-detect for now.',
        });
        if (!cancelled && languageLoadVersionRef.current === loadVersion) setSummaryLang(null);
      }
    };

    loadSummaryLanguage();
    return () => {
      cancelled = true;
    };
  }, [meetingId]);

  const persistLatestLanguageSelection = async () => {
    if (languageSaveLoopRunningRef.current) return;
    languageSaveLoopRunningRef.current = true;

    try {
      while (true) {
        const request = latestLanguageSaveRequestRef.current;
        if (!request) return;

        try {
          const saved = await saveMeetingSummaryLanguage(request.meetingId, request.language);
          const latest = latestLanguageSaveRequestRef.current;
          if (latest?.version === request.version && activeMeetingIdRef.current === request.meetingId) {
            setSummaryLang(saved.language);
            setSummaryLangStorage(saved.storage);
            if (saved.storage === 'local_fallback') {
              toast.info('Summary language saved on this computer.', {
                description: 'This meeting has no recording folder, so the choice is kept here only.',
              });
            }
            if (request.language) {
              addRecent(request.language);
            }
            return;
          }

          if (latest?.version === request.version) return;
        } catch (err) {
          const latest = latestLanguageSaveRequestRef.current;
          if (latest?.version === request.version && activeMeetingIdRef.current === request.meetingId) {
            console.error('Failed to persist summary language:', err);
            toast.error("Couldn't save the summary language.");
            setSummaryLang(request.rollback.language);
            setSummaryLangStorage(request.rollback.storage);
            return;
          }

          console.warn('Ignoring failed stale summary language save:', err);
          if (latest?.version === request.version) return;
        }
      }
    } finally {
      languageSaveLoopRunningRef.current = false;
    }
  };

  const changeLanguage = (code: string | null) => {
    languageLoadVersionRef.current += 1;
    latestLanguageSaveRequestRef.current = {
      version: languageSaveVersionRef.current + 1,
      meetingId,
      language: code,
      rollback: { language: summaryLang, storage: summaryLangStorage },
    };
    languageSaveVersionRef.current += 1;
    setSummaryLang(code);
    void persistLatestLanguageSelection();
  };

  return { summaryLang, summaryLangStorage, changeLanguage };
}

const quietButton =
  'rounded-sm text-muted underline-offset-4 transition-colors duration-150 ease-out hover:text-ink hover:underline disabled:pointer-events-none disabled:opacity-40';

/**
 * The Summary tab: one quiet toolbar row (template menu, Edit, one action button), one --muted
 * line with the model and summary language, optional notes, then the summary, its empty state or
 * the "Writing summary…" state.
 */
export function SummaryPanel({
  meeting,
  isSummaryDirty,
  summaryRef,
  isSaving,
  onSaveAll,
  aiSummary,
  summaryStatus,
  transcripts,
  modelConfig,
  setModelConfig,
  onSaveModelConfig,
  onGenerateSummary,
  onStopGeneration,
  customPrompt,
  onPromptChange,
  onSaveSummary,
  onDirtyChange,
  summaryError,
  getSummaryStatusMessage,
  availableTemplates,
  selectedTemplate,
  onTemplateSelect,
  isModelConfigLoading = false,
  onOpenModelSettings,
}: SummaryPanelProps) {
  const [langPickerOpen, setLangPickerOpen] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [editing, setEditing] = useState(false);
  const [notesOpen, setNotesOpen] = useState(() => customPrompt.trim() !== '');
  const notesId = useId();
  const { summaryLang, summaryLangStorage, changeLanguage } = useMeetingSummaryLanguage(meeting.id);

  // Let generation errors open the model dialog.
  useEffect(() => {
    onOpenModelSettings?.(() => setSettingsDialogOpen(true));
  }, [onOpenModelSettings]);

  const isSummaryLoading =
    summaryStatus === 'waiting' ||
    summaryStatus === 'processing' ||
    summaryStatus === 'summarizing' ||
    summaryStatus === 'regenerating';
  const hasSummary = hasVisibleSummaryContent(aiSummary);
  const hasTranscripts = transcripts.length > 0;
  const hasModel = modelConfig.provider !== null && modelConfig.model !== null;
  const isEditing = editing && hasSummary && !isSummaryLoading;

  // A new generation (or a summary that went away) ends editing.
  useEffect(() => {
    if (isSummaryLoading || !hasSummary) setEditing(false);
  }, [isSummaryLoading, hasSummary]);

  const effectiveLangLabel = summaryLang ? labelForCode(summaryLang) : 'Auto-detect';
  const isLocalFallbackLanguage = summaryLangStorage === 'local_fallback';
  const autoSubtitle = isLocalFallbackLanguage
    ? 'Saved on this computer for meetings without a folder'
    : 'Uses the main language of the transcript';

  const providerLabel = PROVIDER_LABELS[modelConfig.provider] ?? modelConfig.provider;
  const templateName = availableTemplates.find((t) => t.id === selectedTemplate)?.name ?? 'Template';

  const generate = () => {
    if (hasSummary && isSummaryDirty) {
      setConfirmRegenerate(true);
      return;
    }
    void onGenerateSummary(customPrompt);
  };

  const finishEditing = async () => {
    if (summaryRef.current?.isDirty) {
      await onSaveAll();
      // The save failed (the page showed why): keep the edit open.
      if (summaryRef.current?.isDirty) return;
    }
    setEditing(false);
  };

  const discardEdits = () => {
    summaryRef.current?.discardChanges();
    setConfirmDiscard(false);
    setEditing(false);
  };

  const cancelEditing = () => {
    if (summaryRef.current?.isDirty) setConfirmDiscard(true);
    else discardEdits();
  };

  const showToolbar = hasTranscripts || hasSummary;
  const showTemplate = hasTranscripts && availableTemplates.length > 0 && !isEditing;
  const showModelLine = hasTranscripts && !isEditing;
  const showNotes = notesOpen && hasTranscripts && !isEditing && !!onPromptChange;
  const showErrorLine = summaryStatus === 'error' && hasSummary && !isSummaryLoading && !isEditing;

  let action: ReactNode = null;
  if (isSummaryLoading && hasTranscripts) {
    action = (
      <Button type="button" variant="secondary" size="sm" onClick={onStopGeneration}>
        Cancel
      </Button>
    );
  } else if (isEditing) {
    action = (
      <>
        <Button type="button" variant="plain" size="sm" onClick={cancelEditing} disabled={isSaving}>
          Cancel
        </Button>
        <Button type="button" variant="primary" size="sm" onClick={() => void finishEditing()} disabled={isSaving} aria-busy={isSaving || undefined}>
          {isSaving ? <Spinner size={14} className="text-current" /> : null}
          Done
        </Button>
      </>
    );
  } else if (hasSummary) {
    action = (
      <>
        <Button type="button" variant="plain" size="sm" onClick={() => setEditing(true)}>
          Edit
        </Button>
        {hasTranscripts && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={generate}
            disabled={isModelConfigLoading || !hasModel}
            title={isModelConfigLoading ? 'Loading model settings…' : !hasModel ? 'Choose a summary model first' : undefined}
          >
            Regenerate
          </Button>
        )}
      </>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
      {showToolbar && (
        <div className="shrink-0 px-6 pt-4 min-[1000px]:px-8">
          <div className="mx-auto w-full max-w-[760px]">
            <div className="flex min-h-8 items-center gap-2">
              {showTemplate && (
                <Menu
                  aria-label="Summary template"
                  trigger={
                    <Button
                      type="button"
                      variant="plain"
                      size="sm"
                      className="-ml-3 min-w-0 max-w-[60%]"
                      disabled={isSummaryLoading}
                      title="Summary template"
                    >
                      <span className="truncate">{templateName}</span>
                      <ChevronDown className="text-muted" aria-hidden="true" />
                    </Button>
                  }
                >
                  {availableTemplates.map((template) => {
                    const selected = template.id === selectedTemplate;
                    return (
                      <MenuItem
                        key={template.id}
                        title={template.description}
                        icon={selected ? <Check aria-hidden="true" className="!text-ink" /> : <span aria-hidden="true" className="size-4 shrink-0" />}
                        onSelect={() => onTemplateSelect(template.id, template.name)}
                      >
                        {template.name}
                        {selected && <span className="sr-only">, selected</span>}
                      </MenuItem>
                    );
                  })}
                </Menu>
              )}
              {isEditing && <span className="text-body font-medium text-ink">Editing summary</span>}

              <div className="ml-auto flex shrink-0 items-center gap-1.5">{action}</div>
            </div>

            {showModelLine && (
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-footnote text-muted">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  {hasModel ? (
                    <span className="truncate" title={`Summary model: ${providerLabel} · ${modelConfig.model}`}>
                      {modelConfig.model}
                    </span>
                  ) : (
                    <span>No summary model</span>
                  )}
                  <span aria-hidden="true">·</span>
                  <Popover open={langPickerOpen} onOpenChange={setLangPickerOpen}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className={quietButton}
                        title={`Summary language${isLocalFallbackLanguage ? ' (saved on this computer)' : ''}`}
                        aria-label={`Summary language: ${effectiveLangLabel}. Change`}
                      >
                        {effectiveLangLabel}
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-auto border-0 bg-transparent p-0 shadow-none">
                      <LanguagePickerPopover
                        value={summaryLang}
                        onChange={(code) => {
                          setLangPickerOpen(false);
                          changeLanguage(code);
                        }}
                        onClose={() => setLangPickerOpen(false)}
                        autoSubtitle={autoSubtitle}
                      />
                    </PopoverContent>
                  </Popover>
                </span>
                <button
                  type="button"
                  className={textLinkClasses}
                  onClick={() => setSettingsDialogOpen(true)}
                  // The dialog remembers the config it opened with (Cancel restores it), so it waits
                  // until the saved config has loaded.
                  disabled={isModelConfigLoading}
                  aria-label={hasModel ? 'Change summary model' : 'Choose summary model'}
                >
                  {hasModel ? 'Change' : 'Choose'}
                </button>

                {onPromptChange && !isSummaryLoading && (
                  <button
                    type="button"
                    className={`ml-auto ${textLinkClasses}`}
                    aria-expanded={notesOpen}
                    aria-controls={notesOpen ? notesId : undefined}
                    onClick={() => setNotesOpen((open) => !open)}
                  >
                    {notesOpen ? 'Hide notes' : customPrompt.trim() ? 'Edit notes' : 'Add notes'}
                  </button>
                )}
              </div>
            )}

            {showNotes && (
              <Textarea
                id={notesId}
                aria-label="Notes for the summary"
                placeholder="Names, goals or anything the summary should know"
                className="custom-scrollbar mt-3 resize-y"
                rows={3}
                value={customPrompt}
                disabled={isSummaryLoading}
                onChange={(event) => onPromptChange?.(event.target.value)}
              />
            )}

            {showErrorLine && (
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
                <p role="alert" className="min-w-0 text-body text-rec">
                  {summaryError || getSummaryStatusMessage('error')}
                </p>
                <Button type="button" variant="plain" size="sm" className="-ml-1" onClick={generate} disabled={!hasModel}>
                  Try again
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {isSummaryLoading ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 pb-16 text-center" role="status">
          {summaryStatus === 'waiting' ? (
            <>
              <p className="text-headline text-ink">Waiting for transcription to finish</p>
              <p className="max-w-xs text-small text-muted">
                The summary starts on its own when the recording stops and the transcript is done.
              </p>
            </>
          ) : (
            <>
              <p className="text-headline text-ink">Writing summary…</p>
              <Progress className="w-48" label="Writing summary" />
            </>
          )}
        </div>
      ) : !hasSummary ? (
        <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto">
          <EmptyStateSummary
            onGenerate={() => void onGenerateSummary(customPrompt)}
            hasModel={hasModel}
            isGenerating={isSummaryLoading}
            error={summaryError}
            hasTranscript={hasTranscripts}
            onChooseModel={() => setSettingsDialogOpen(true)}
          />
        </div>
      ) : (
        <SummaryView
          ref={summaryRef}
          summaryData={aiSummary}
          onSave={onSaveSummary}
          onDirtyChange={onDirtyChange}
          onRequestSave={onSaveAll}
          editing={isEditing}
        />
      )}

      <Dialog open={settingsDialogOpen} onOpenChange={setSettingsDialogOpen}>
        <DialogContent aria-describedby={undefined} showCloseButton={false}>
          <DialogTitle>Summary model</DialogTitle>
          {settingsDialogOpen && (
            <Suspense fallback={<Spinner label="Loading model settings" />}>
              <ModelSettingsModal
                onSave={async (config) => {
                  await onSaveModelConfig(config);
                  setSettingsDialogOpen(false);
                }}
                modelConfig={modelConfig}
                setModelConfig={setModelConfig}
                skipInitialFetch={true}
                layout="dialog"
                onCancel={() => setSettingsDialogOpen(false)}
              />
            </Suspense>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmRegenerate}
        onOpenChange={setConfirmRegenerate}
        title="Discard your changes?"
        description="Regenerating replaces your unsaved edits with a new summary."
        confirmLabel="Regenerate"
        tone="danger"
        onConfirm={() => {
          setConfirmRegenerate(false);
          void onGenerateSummary(customPrompt);
        }}
      />

      <ConfirmDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title="Discard your changes?"
        description="Your edits to the summary haven't been saved."
        confirmLabel="Discard"
        tone="danger"
        onConfirm={discardEdits}
      />
    </div>
  );
}
