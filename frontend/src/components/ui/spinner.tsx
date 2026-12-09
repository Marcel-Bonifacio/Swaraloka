import { clsx } from 'clsx';

export interface SpinnerProps {
  /** Diameter in px. Default 16. */
  size?: number;
  /** Accessible text. Without it the spinner is decorative. */
  label?: string;
  className?: string;
}

/** Small rotating ring (CSS only), --muted by default; pass className="text-current" inside buttons. */
export function Spinner({ size = 16, label, className }: SpinnerProps) {
  return (
    <span
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={clsx('inline-block shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent text-muted', className)}
      style={{ width: size, height: size }}
    />
  );
}

export default Spinner;
