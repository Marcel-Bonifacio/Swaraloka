import { useState, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { MenuItem, MoreMenu } from '@/components/ui/menu';

export type ModelCardState = 'available' | 'missing' | 'downloading' | 'cancelling' | 'error' | 'corrupted';

export interface ModelCardProps {
  /** Friendly model name. */
  name: string;
  /** One short phrase shown after the size, for example "Most accurate, slower". */
  tagline?: ReactNode;
  /** Short facts (size first). */
  meta?: ReactNode[];
  /** Extra quiet text after the name (for example a quantization label). */
  badges?: ReactNode;
  state: ModelCardState;
  selected?: boolean;
  recommended?: boolean;
  /** 0-100 while downloading. */
  progress?: number | null;
  /** Shown instead of the facts while downloading, for example "120 MB of 670 MB". */
  progressText?: ReactNode;
  /** Message for the error or corrupted state. */
  errorText?: ReactNode;
  onSelect?: () => void;
  onDownload?: () => void;
  onCancel?: () => void;
  /** Delete a downloaded model (asks first) or a corrupted file (no question). */
  onDelete?: () => void;
  /** Hide the delete action for an available model (for example the selected built-in model). */
  canDeleteAvailable?: boolean;
  /** Label of the select button. */
  selectLabel?: string;
  /** Label of the download button for a missing model. */
  downloadLabel?: string;
  /** Label of the download button for a corrupted file. */
  redownloadLabel?: string;
}

/** Joins non-empty facts with a middle dot. */
function joinFacts(items: ReactNode[]): ReactNode[] {
  const out: ReactNode[] = [];
  items
    .filter((item) => item !== null && item !== undefined && item !== false && item !== '')
    .forEach((item, index) => {
      if (index > 0) out.push(<span key={`sep-${index}`} aria-hidden="true"> · </span>);
      out.push(<span key={index}>{item}</span>);
    });
  return out;
}

/**
 * One downloadable model as a row of a grouped list (wrap rows in SettingsGroup): name and
 * size on the left; on the right Download, a progress bar with a percentage, a tick with
 * "In use", or "Use".
 */
export function ModelCard({
  name,
  tagline,
  meta = [],
  badges,
  state,
  selected = false,
  recommended = false,
  progress = null,
  progressText,
  errorText,
  onSelect,
  onDownload,
  onCancel,
  onDelete,
  canDeleteAvailable = true,
  selectLabel = 'Use',
  downloadLabel = 'Download',
  redownloadLabel = 'Download again',
}: ModelCardProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const isAvailable = state === 'available';
  const inProgress = state === 'downloading' || state === 'cancelling';
  const isSelected = selected && isAvailable;
  const percent = typeof progress === 'number' && Number.isFinite(progress) ? Math.round(progress) : null;

  const facts =
    inProgress && progressText
      ? [progressText]
      : [...meta, recommended ? 'Recommended' : null, tagline ?? null];

  return (
    <div
      data-state={state}
      data-selected={isSelected || undefined}
      className="flex min-h-14 items-center gap-4 px-4 py-2.5"
    >
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2 text-body font-medium text-ink">
          <span className="min-w-0 truncate">{name}</span>
          {badges ? <span className="text-small font-normal text-muted">{badges}</span> : null}
        </p>
        {facts.some(Boolean) ? (
          <p className="mt-0.5 text-small tabular-nums text-muted">{joinFacts(facts)}</p>
        ) : null}
        {errorText && (state === 'error' || state === 'corrupted') ? (
          <p className="mt-0.5 text-small text-rec">{errorText}</p>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {inProgress ? (
          state === 'cancelling' ? (
            <span className="text-small text-muted" aria-live="polite">
              Cancelling…
            </span>
          ) : (
            <>
              <Progress value={percent} label={`Downloading ${name}`} className="w-24" />
              <span className="w-9 text-right text-small tabular-nums text-muted" aria-hidden="true">
                {percent !== null ? `${percent}%` : ''}
              </span>
              {onCancel ? (
                <Button size="sm" variant="plain" type="button" onClick={onCancel} aria-label={`Cancel download of ${name}`}>
                  Cancel
                </Button>
              ) : null}
            </>
          )
        ) : null}

        {isSelected ? (
          <span className="inline-flex items-center gap-1 text-small font-medium text-ink">
            <Check aria-hidden="true" className="size-4 text-ok" />
            In use
          </span>
        ) : null}

        {isAvailable && !isSelected && onSelect ? (
          <Button size="sm" variant="secondary" type="button" onClick={onSelect} aria-label={`${selectLabel} ${name}`}>
            {selectLabel}
          </Button>
        ) : null}

        {state === 'missing' && onDownload ? (
          <Button size="sm" variant="secondary" type="button" onClick={onDownload} aria-label={`${downloadLabel} ${name}`}>
            {downloadLabel}
          </Button>
        ) : null}

        {state === 'error' && onDownload ? (
          <Button size="sm" variant="secondary" type="button" onClick={onDownload} aria-label={`Try downloading ${name} again`}>
            Try again
          </Button>
        ) : null}

        {state === 'corrupted' ? (
          <>
            {onDelete ? (
              <Button size="sm" variant="danger" type="button" onClick={onDelete} aria-label={`Delete ${name}`}>
                Delete
              </Button>
            ) : null}
            {onDownload ? (
              <Button size="sm" variant="secondary" type="button" onClick={onDownload} aria-label={`${redownloadLabel}: ${name}`}>
                {redownloadLabel}
              </Button>
            ) : null}
          </>
        ) : null}

        {isAvailable && onDelete && canDeleteAvailable ? (
          <MoreMenu size="sm" label={`More for ${name}`} triggerClassName={clsx('text-muted hover:text-ink')}>
            <MenuItem destructive onSelect={() => setConfirmDelete(true)}>
              Delete…
            </MenuItem>
          </MoreMenu>
        ) : null}
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${name}?`}
        description="The model file is removed from this computer. You can download it again later."
        confirmLabel="Delete"
        tone="danger"
        onConfirm={() => {
          setConfirmDelete(false);
          onDelete?.();
        }}
      />
    </div>
  );
}

export default ModelCard;
