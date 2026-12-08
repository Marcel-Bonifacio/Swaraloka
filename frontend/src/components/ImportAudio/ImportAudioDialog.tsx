import React, { useState, useEffect, useCallback, useId, useMemo, useRef } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { NativeSelect } from '../ui/select';
import { Progress } from '../ui/progress';
import { Spinner } from '../ui/spinner';
import { SettingsGroup, SettingsRow } from '../molecules/settings-section';
import { toast } from 'sonner';
import { useConfig } from '@/contexts/ConfigContext';
import { useImportAudio, ImportResult } from '@/hooks/useImportAudio';
import { useRouter } from '@/lib/navigation';
import { useSidebar } from '../Sidebar/SidebarProvider';
import { LANGUAGES } from '@/constants/languages';
import { getAudioFormatsDisplayList } from '@/constants/audioFormats';
import { useTranscriptionModels, ModelOption } from '@/hooks/useTranscriptionModels';

interface ImportAudioDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preselectedFile?: string | null;
  onComplete?: () => void;
}

function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);

  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${minutes}:${secs.toString().padStart(2, '0')}`;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

const PROVIDER_LABEL: Record<ModelOption['provider'], string> = {
  whisper: 'Whisper',
  parakeet: 'Parakeet',
};

/** Option label: the friendly model name and its size, as in Re-transcribe and Settings. */
function modelLabel(model: ModelOption): string {
  // Options sit under a Whisper or Parakeet group, so Whisper models need no prefix.
  return `${model.provider === 'parakeet' ? model.displayName : model.name} · ${Math.round(model.size_mb)} MB`;
}

export function ImportAudioDialog({
  open,
  onOpenChange,
  preselectedFile,
  onComplete,
}: ImportAudioDialogProps) {
  const router = useRouter();
  const { refetchMeetings } = useSidebar();
  const { selectedLanguage, transcriptModelConfig } = useConfig();
  const titleId = useId();
  const languageId = useId();
  const modelId = useId();

  const [title, setTitle] = useState('');
  const [selectedLang, setSelectedLang] = useState(selectedLanguage || 'auto');
  const [titleModifiedByUser, setTitleModifiedByUser] = useState(false);

  // Always start as false — represents "dialog has not yet been opened".
  // Do NOT initialize from the `open` prop: if the component mounts with open=true
  // (e.g. drag-drop path), we still need the initialization effect to run.
  const prevOpenRef = useRef(false);

  // Use centralized model fetching hook
  const {
    availableModels,
    selectedModelKey,
    setSelectedModelKey,
    loadingModels,
    fetchModels,
    resetSelection,
  } = useTranscriptionModels(transcriptModelConfig);

  const handleImportComplete = useCallback((result: ImportResult) => {
    toast.success(`Audio imported. ${result.segments_count} ${result.segments_count === 1 ? 'segment' : 'segments'}.`);

    // Refresh meetings list then navigate to the imported meeting
    refetchMeetings();
    onComplete?.();
    onOpenChange(false);
    router.push(`/meeting-details?id=${result.meeting_id}`);
  }, [router, refetchMeetings, onComplete, onOpenChange]);

  // The dialog stays open and shows the error itself, so no toast.
  const handleImportError = useCallback((_error: string) => {}, []);

  const {
    status,
    fileInfo,
    progress,
    error,
    isProcessing,
    selectFile,
    validateFile,
    startImport,
    cancelImport,
    reset,
  } = useImportAudio({
    onComplete: handleImportComplete,
    onError: handleImportError,
  });

  // Reset state only when dialog transitions from closed to open
  // This prevents re-initialization when config changes while dialog is already open (Bug #4 & #5)
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    // Only initialize when transitioning from closed (false) to open (true)
    if (open && !wasOpen) {
      reset();
      resetSelection();
      setTitle('');
      setTitleModifiedByUser(false);
      setSelectedLang(selectedLanguage || 'auto');

      // Validate preselected file if provided
      if (preselectedFile) {
        validateFile(preselectedFile).then((info) => {
          if (info) {
            setTitle(info.filename);
          }
        });
      }

      // Fetch available models using centralized hook
      fetchModels();
    }
  }, [open, preselectedFile, selectedLanguage, transcriptModelConfig, reset, resetSelection, validateFile, fetchModels]);

  // Update title when fileInfo changes
  useEffect(() => {
    if (fileInfo && !title && !titleModifiedByUser) {
      setTitle(fileInfo.filename);
    }
  }, [fileInfo, title, titleModifiedByUser]);

  const selectedModel = useMemo((): ModelOption | undefined => {
    if (!selectedModelKey) return undefined;
    const colonIndex = selectedModelKey.indexOf(':');
    if (colonIndex === -1) return undefined;
    const provider = selectedModelKey.slice(0, colonIndex);
    const name = selectedModelKey.slice(colonIndex + 1);
    return availableModels.find((m) => m.provider === provider && m.name === name);
  }, [selectedModelKey, availableModels]);
  const isParakeetModel = selectedModel?.provider === 'parakeet';

  useEffect(() => {
    if (isParakeetModel && selectedLang !== 'auto') {
      setSelectedLang('auto');
    }
  }, [isParakeetModel, selectedLang]);

  const modelGroups = useMemo(() => {
    const groups: { provider: ModelOption['provider']; models: ModelOption[] }[] = [];
    for (const model of availableModels) {
      let group = groups.find((g) => g.provider === model.provider);
      if (!group) {
        group = { provider: model.provider, models: [] };
        groups.push(group);
      }
      group.models.push(model);
    }
    return groups;
  }, [availableModels]);

  const handleSelectFile = async () => {
    const info = await selectFile();
    if (info) {
      setTitle(info.filename);
    }
  };

  const handleStartImport = async () => {
    if (!fileInfo) return;

    await startImport(
      fileInfo.path,
      title || fileInfo.filename,
      isParakeetModel ? null : selectedLang === 'auto' ? null : selectedLang,
      selectedModel?.name || null,
      selectedModel?.provider || null
    );
  };

  const handleCancel = async () => {
    if (isProcessing) {
      await cancelImport();
      toast.info('Import cancelled.');
    }
    onOpenChange(false);
  };

  // Prevent closing during processing
  const handleOpenChange = (newOpen: boolean) => {
    if (!newOpen && isProcessing) {
      return;
    }
    onOpenChange(newOpen);
  };

  const handleEscapeKeyDown = (event: KeyboardEvent) => {
    if (isProcessing) {
      event.preventDefault();
    }
  };

  const handleInteractOutside = (event: Event) => {
    if (isProcessing) {
      event.preventDefault();
    }
  };

  const percent = progress ? Math.min(progress.progress_percentage, 100) : 0;

  const fileDetail = fileInfo
    ? [formatDuration(fileInfo.duration_seconds), formatFileSize(fileInfo.size_bytes), fileInfo.format.toUpperCase()]
        .filter(Boolean)
        .join(' · ')
    : getAudioFormatsDisplayList();

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-[560px]"
        showCloseButton={false}
        onEscapeKeyDown={handleEscapeKeyDown}
        onInteractOutside={handleInteractOutside}
      >
        <DialogHeader className="pr-0">
          <DialogTitle>
            {isProcessing ? 'Importing…' : error ? "Couldn't import audio" : 'Import audio'}
          </DialogTitle>
          {!error && (
            <DialogDescription>
              {isProcessing
                ? progress?.message || 'Preparing…'
                : 'Creates a meeting with a transcript from an audio file.'}
            </DialogDescription>
          )}
        </DialogHeader>

        {!isProcessing && !error && (
          <div className="space-y-2">
            <SettingsGroup>
              <SettingsRow
                label={fileInfo ? <span className="block truncate" title={fileInfo.filename}>{fileInfo.filename}</span> : 'File'}
                description={<span className="tabular-nums">{fileDetail}</span>}
                control={
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleSelectFile}
                    disabled={status === 'validating'}
                    aria-label={fileInfo ? 'Choose a different file' : 'Choose a file'}
                  >
                    {status === 'validating' && <Spinner size={12} className="text-current" />}
                    {status === 'validating' ? 'Checking…' : 'Choose…'}
                  </Button>
                }
              />

              {fileInfo && (
                <SettingsRow
                  label="Title"
                  htmlFor={titleId}
                  control={
                    <Input
                      id={titleId}
                      value={title}
                      onChange={(e) => {
                        setTitle(e.target.value);
                        setTitleModifiedByUser(true);
                      }}
                      placeholder="Untitled"
                      className="w-56"
                    />
                  }
                />
              )}

              {!isParakeetModel ? (
                <SettingsRow
                  label="Language"
                  htmlFor={languageId}
                  control={
                    <NativeSelect
                      id={languageId}
                      value={selectedLang}
                      onChange={(e) => setSelectedLang(e.target.value)}
                      wrapperClassName="w-56"
                    >
                      {LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.name}
                        </option>
                      ))}
                    </NativeSelect>
                  }
                />
              ) : (
                <SettingsRow
                  label="Language"
                  description="Parakeet always detects the language."
                  value="Auto-detect"
                />
              )}

              {availableModels.length > 0 && (
                <SettingsRow
                  label="Model"
                  htmlFor={modelId}
                  control={
                    <NativeSelect
                      id={modelId}
                      value={selectedModelKey}
                      onChange={(e) => setSelectedModelKey(e.target.value)}
                      disabled={loadingModels}
                      wrapperClassName="w-56"
                    >
                      {!selectedModelKey && (
                        <option value="" disabled>
                          {loadingModels ? 'Loading…' : 'Choose a model'}
                        </option>
                      )}
                      {modelGroups.map((group) => (
                        <optgroup key={group.provider} label={PROVIDER_LABEL[group.provider]}>
                          {group.models.map((model) => (
                            <option
                              key={`${model.provider}:${model.name}`}
                              value={`${model.provider}:${model.name}`}
                            >
                              {modelLabel(model)}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </NativeSelect>
                  }
                />
              )}
            </SettingsGroup>
            {!fileInfo && <p className="px-1 text-small text-muted">You can also drop a file on the window.</p>}
          </div>
        )}

        {/* Progress display */}
        {isProcessing && (
          <div className="space-y-2" aria-live="polite">
            <Progress value={progress ? percent : null} label="Import progress" />
            {progress && (
              <div className="flex justify-between gap-4 text-small text-muted tabular-nums">
                <span className="min-w-0 truncate">{progress.stage}</span>
                <span>{Math.round(progress.progress_percentage)}%</span>
              </div>
            )}
            {/* progress.message is already shown as the dialog description above. */}
          </div>
        )}

        {/* Error display: one red line. */}
        {error && (
          <p className="break-words text-body text-rec" role="alert">
            {error}
          </p>
        )}

        <DialogFooter>
          {!isProcessing && !error && (
            <>
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="button" onClick={handleStartImport} disabled={!fileInfo}>
                Import
              </Button>
            </>
          )}
          {isProcessing && (
            <Button type="button" variant="secondary" onClick={handleCancel}>
              Cancel
            </Button>
          )}
          {error && (
            <>
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                Close
              </Button>
              <Button type="button" onClick={reset}>
                Try again
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
