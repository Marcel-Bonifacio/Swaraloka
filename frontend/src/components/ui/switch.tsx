import { forwardRef, useState, type ButtonHTMLAttributes } from 'react';
import { clsx } from 'clsx';

export interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'value'> {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
}

/** iOS-style on/off switch: a <button role="switch"> so it works with <label htmlFor>. */
export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  { checked, defaultChecked = false, onCheckedChange, disabled, className, onClick, ...props },
  ref,
) {
  const [internal, setInternal] = useState(defaultChecked);
  const isOn = checked ?? internal;
  return (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={isOn}
      data-state={isOn ? 'checked' : 'unchecked'}
      disabled={disabled}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (checked === undefined) setInternal(!isOn);
        onCheckedChange?.(!isOn);
      }}
      className={clsx(
        // iOS style: green (--ok) when on, --border when off.
        'relative inline-flex h-[22px] w-[38px] shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-150 ease-out',
        'disabled:cursor-not-allowed disabled:opacity-40',
        isOn ? 'bg-ok' : 'bg-border',
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className={clsx(
          'pointer-events-none block size-[18px] rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.2),0_2px_6px_rgb(0_0_0/0.1)] dark:shadow-none transition-transform duration-150 ease-out',
          isOn ? 'translate-x-4' : 'translate-x-0',
        )}
      />
    </button>
  );
});

export default Switch;
