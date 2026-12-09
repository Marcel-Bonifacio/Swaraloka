import { useRef, type HTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { clsx } from 'clsx';

/*
 * Segmented control for small option sets (settings). Accessible as a radio group: one tab stop,
 * arrow keys move the selection (Left/Up previous, Right/Down next, Home/End), disabled options
 * are skipped. Controlled: pass `value` and `onChange`.
 *
 *   <Segmented
 *     aria-label="Engine"
 *     value={engine}
 *     onChange={setEngine}
 *     options={[
 *       { value: 'whisper', label: 'Whisper' },
 *       { value: 'parakeet', label: 'Parakeet' },
 *     ]}
 *   />
 *
 * Track: grey fill, 8px radius, 2px padding. Selected segment: --bg with a soft shadow (light)
 * or a hairline border (dark).
 */

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
  /** Accessible name when `label` is an icon. */
  ariaLabel?: string;
  /** Tooltip. */
  title?: string;
}

export interface SegmentedProps<T extends string = string>
  extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'defaultValue' | 'role'> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  /** sm: 28px track, 13px text. md (default): 32px track, 14px text. */
  size?: 'sm' | 'md';
  disabled?: boolean;
  /** Stretch segments to fill the container width. */
  fullWidth?: boolean;
}

const SIZES = {
  sm: { track: 'h-7', segment: 'h-6 px-2.5 text-footnote' },
  md: { track: 'h-8', segment: 'h-7 px-3 text-body' },
} as const;

export function Segmented<T extends string = string>({
  options,
  value,
  onChange,
  size = 'md',
  disabled = false,
  fullWidth = false,
  className,
  onKeyDown,
  ...props
}: SegmentedProps<T>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const enabled = (index: number) => !disabled && !options[index]?.disabled;
  const selectedIndex = options.findIndex((option) => option.value === value);
  // The one tab stop: the selected option, or the first enabled one when nothing matches.
  const tabStop = selectedIndex >= 0 && enabled(selectedIndex) ? selectedIndex : options.findIndex((_, i) => enabled(i));

  const move = (from: number, step: 1 | -1) => {
    const count = options.length;
    for (let offset = 1; offset <= count; offset++) {
      const index = (from + step * offset + count * count) % count;
      if (enabled(index)) return index;
    }
    return -1;
  };

  const select = (index: number) => {
    if (index < 0) return;
    refs.current[index]?.focus();
    if (options[index].value !== value) onChange(options[index].value);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    const current = refs.current.findIndex((node) => node === document.activeElement);
    const from = current >= 0 ? current : Math.max(tabStop, 0);
    let next = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = move(from, 1);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = move(from, -1);
    else if (event.key === 'Home') next = move(-1, 1);
    else if (event.key === 'End') next = move(options.length, -1);
    else return;
    event.preventDefault();
    select(next);
  };

  return (
    <div
      role="radiogroup"
      aria-disabled={disabled || undefined}
      onKeyDown={handleKeyDown}
      className={clsx(
        'items-center gap-0.5 rounded-control bg-fill p-0.5',
        fullWidth ? 'flex w-full' : 'inline-flex',
        SIZES[size].track,
        className,
      )}
      {...props}
    >
      {options.map((option, index) => {
        const checked = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={option.ariaLabel}
            title={option.title}
            tabIndex={index === tabStop ? 0 : -1}
            disabled={!enabled(index)}
            data-state={checked ? 'on' : 'off'}
            onClick={() => select(index)}
            className={clsx(
              'inline-flex min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[6px] font-medium',
              'transition-colors duration-150 ease-out disabled:cursor-not-allowed disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0',
              fullWidth && 'flex-1',
              SIZES[size].segment,
              checked
                ? 'bg-bg text-ink shadow-[0_1px_2px_rgb(0_0_0/0.1),0_0_0_0.5px_rgb(0_0_0/0.04)] dark:border dark:border-border dark:shadow-none'
                : 'text-muted hover:text-ink',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export default Segmented;
