import { forwardRef, type HTMLAttributes } from 'react';
import { clsx } from 'clsx';

/*
 * Chips: 24px high, rounded-full, 12px medium text, padding 0 10px.
 *   neutral  grey fill, --muted text. Metadata only (language, model, template).
 *   rec      --rec text on a 10% red tint with a 6px red dot. Recording status only.
 * No other colours.
 *
 *   <Chip variant="rec">Recording</Chip>
 *   <Chip>Paused</Chip>
 *   <Chip>English</Chip>
 */
export type ChipVariant = 'neutral' | 'rec';

export interface ChipProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: ChipVariant;
  /** Show the leading dot. Default: true for `rec`, false for `neutral`. */
  dot?: boolean;
  /** Pulse the dot (1s, opacity only). Default: true for `rec`. Off under reduced motion. */
  pulse?: boolean;
}

const VARIANTS: Record<ChipVariant, string> = {
  neutral: 'bg-fill text-muted',
  rec: 'bg-rec/10 text-rec',
};

export const Chip = forwardRef<HTMLSpanElement, ChipProps>(function Chip(
  { variant = 'neutral', dot, pulse, className, children, ...props },
  ref,
) {
  const isRec = variant === 'rec';
  const showDot = dot ?? isRec;
  const pulseDot = pulse ?? isRec;
  return (
    <span
      ref={ref}
      data-variant={variant}
      className={clsx(
        'inline-flex h-6 max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-small font-medium tabular-nums',
        VARIANTS[variant] ?? VARIANTS.neutral,
        className,
      )}
      {...props}
    >
      {showDot ? (
        <span
          aria-hidden="true"
          className={clsx('size-1.5 shrink-0 rounded-full', isRec ? 'bg-rec' : 'bg-current', pulseDot && 'rec-pulse')}
        />
      ) : null}
      <span className="truncate">{children}</span>
    </span>
  );
});

export default Chip;
