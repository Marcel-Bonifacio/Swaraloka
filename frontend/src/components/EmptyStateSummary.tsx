import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

interface EmptyStateSummaryProps {
  onGenerate: () => void;
  hasModel: boolean;
  isGenerating?: boolean;
  error?: string | null;
  /** False when the meeting has no transcript to summarise. Default true. */
  hasTranscript?: boolean;
  /** Opens the summary model settings; offered instead of "Create summary" when no model is set. */
  onChooseModel?: () => void;
}

/**
 * The Summary tab before a summary exists: one title, one line of text and one button.
 * A failed attempt shows one red line and "Try again".
 */
export function EmptyStateSummary({
  onGenerate,
  hasModel,
  isGenerating = false,
  error = null,
  hasTranscript = true,
  onChooseModel,
}: EmptyStateSummaryProps) {
  const chooseModel = !hasModel && hasTranscript ? onChooseModel : undefined;

  const description = !hasTranscript
    ? "There's no transcript to summarise."
    : !hasModel
      ? 'Choose a summary model to create a summary.'
      : 'Create a summary from the transcript.';

  return (
    <div className="flex flex-col items-center px-6 py-16 text-center">
      <h2 className="text-headline text-ink">No summary yet</h2>
      {error ? (
        <p role="alert" className="mt-1 max-w-md text-body text-rec">
          {error}
        </p>
      ) : (
        <p className="mt-1 max-w-sm text-body text-muted">{description}</p>
      )}

      {hasTranscript &&
        (chooseModel ? (
          <Button type="button" className="mt-5" onClick={chooseModel}>
            Choose model
          </Button>
        ) : (
          <Button
            type="button"
            className="mt-5"
            onClick={onGenerate}
            disabled={!hasModel || isGenerating}
            title={!hasModel ? 'Choose a summary model first' : undefined}
          >
            {isGenerating ? <Spinner size={14} className="text-current" /> : null}
            {isGenerating ? 'Writing summary…' : error ? 'Try again' : 'Create summary'}
          </Button>
        ))}
    </div>
  );
}
