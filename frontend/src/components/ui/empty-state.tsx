import type { ReactNode } from 'react';
import { clsx } from 'clsx';

export interface EmptyStateProps {
  /** Optional line icon (lucide-react), shown at 28px in --muted. No illustrations. */
  icon?: ReactNode;
  /** One short title, for example "No summary yet". */
  title: ReactNode;
  /** One line of --muted text. */
  description?: ReactNode;
  /** At most one button. */
  action?: ReactNode;
  className?: string;
}

/** Centred placeholder for an empty list or panel: title, one line of text, at most one button. */
export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={clsx('flex flex-col items-center justify-center px-6 py-12 text-center', className)}>
      {icon ? (
        <div aria-hidden="true" className="mb-3 text-muted [&_svg]:size-7 [&_svg]:stroke-[1.5]">
          {icon}
        </div>
      ) : null}
      <p className="text-headline text-ink">{title}</p>
      {description ? <p className="mt-1 max-w-sm text-body text-muted">{description}</p> : null}
      {action ? <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{action}</div> : null}
    </div>
  );
}

export default EmptyState;
