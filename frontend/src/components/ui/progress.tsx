import { forwardRef, type HTMLAttributes } from 'react';
import { clsx } from 'clsx';

export interface ProgressProps extends HTMLAttributes<HTMLDivElement> {
  /** 0..max. Leave undefined or null for an indeterminate bar. */
  value?: number | null;
  max?: number;
  /** Extra classes for the filled part. */
  indicatorClassName?: string;
  /** Accessible name, for example "Downloading model". */
  label?: string;
}

/** Thin progress bar (determinate or indeterminate): an --ink fill on a --subtle track. */
export const Progress = forwardRef<HTMLDivElement, ProgressProps>(function Progress(
  { value, max = 100, indicatorClassName, label, className, ...props },
  ref,
) {
  const determinate = typeof value === 'number' && Number.isFinite(value);
  const percent = determinate ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div
      ref={ref}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={determinate ? Math.round(value) : undefined}
      data-state={determinate ? (percent >= 100 ? 'complete' : 'loading') : 'indeterminate'}
      className={clsx('relative h-1 w-full overflow-hidden rounded-full bg-ink/10', className)}
      {...props}
    >
      <div
        className={clsx(
          'h-full rounded-full bg-ink',
          determinate ? 'transition-[width] duration-300 ease-out' : 'progress-indeterminate w-2/5',
          indicatorClassName,
        )}
        style={determinate ? { width: `${percent}%` } : undefined}
      />
    </div>
  );
});

export default Progress;
