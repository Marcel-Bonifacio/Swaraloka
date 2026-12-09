import type { HTMLAttributes } from 'react';
import { clsx } from 'clsx';

/** Keyboard key, for example <Kbd>Esc</Kbd>. */
export function Kbd({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      className={clsx(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] border border-border px-1 font-sans text-caption font-medium text-muted',
        className,
      )}
      {...props}
    />
  );
}

export default Kbd;
