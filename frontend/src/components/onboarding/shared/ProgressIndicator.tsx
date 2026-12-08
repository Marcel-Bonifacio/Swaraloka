import React from 'react';
import { clsx } from 'clsx';

interface ProgressIndicatorProps {
  /** 1-based index of the current step. */
  current: number;
  /** Number of steps. Ignored when `labels` is given. */
  total: number;
  /** Step names, read by screen readers (the dots have no visible text). */
  labels?: string[];
  /** Called with a 1-based step index when a finished step's dot is clicked. Omit to make dots static. */
  onStepClick?: (step: number) => void;
  className?: string;
}

/** Small page dots: the current step is a short --ink bar, other steps are faint dots. */
export function ProgressIndicator({ current, total, labels, onStepClick, className }: ProgressIndicatorProps) {
  const count = labels?.length ?? total;
  const steps = Array.from({ length: count }, (_, i) => i + 1);

  return (
    <ol aria-label="Setup progress" className={clsx('flex items-center gap-1', className)}>
      {steps.map((step, index) => {
        const isActive = step === current;
        const isCompleted = step < current;
        const isClickable = isCompleted && !!onStepClick;
        const label = labels?.[index] ?? `Step ${step}`;
        const description = `Step ${step} of ${count}: ${label}`;

        const dot = (
          <span
            aria-hidden="true"
            className={clsx(
              'block h-1.5 rounded-full transition-all duration-150 ease-out',
              isActive ? 'w-4 bg-ink' : 'w-1.5',
              !isActive && (isCompleted ? 'bg-ink/40' : 'bg-ink/15'),
            )}
          />
        );

        return (
          <li key={step} className="flex" aria-current={isActive ? 'step' : undefined}>
            {isClickable ? (
              <button
                type="button"
                onClick={() => onStepClick?.(step)}
                aria-label={`Back to ${label}`}
                title={`Back to ${label}`}
                className="flex h-5 items-center rounded-full px-1 [&>span]:hover:bg-ink/70"
              >
                {dot}
              </button>
            ) : (
              <span className="flex h-5 items-center px-1">
                {dot}
                <span className="sr-only">
                  {description}
                  {isCompleted ? ', done' : ''}
                </span>
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
