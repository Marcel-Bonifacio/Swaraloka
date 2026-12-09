import { forwardRef, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { clsx } from 'clsx';
import { Search } from 'lucide-react';

/**
 * Shared look for text fields (Input, Textarea, NativeSelect): subtle fill (--fill), no border in light,
 * a --border hairline in dark, 8px radius. Focus shows the global brand ring (2px, 2px offset).
 */
export const fieldClasses =
  'w-full min-w-0 rounded-control border border-transparent bg-fill px-3 text-body text-ink ' +
  'dark:border-border placeholder:text-muted transition-colors duration-150 ease-out ' +
  'disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-rec';

export type InputProps = InputHTMLAttributes<HTMLInputElement>;

/** Single-line text field, 32px high. */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, type = 'text', ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      type={type}
      className={clsx(
        fieldClasses,
        'h-8 py-1.5 file:mr-3 file:border-0 file:bg-transparent file:text-small file:font-medium file:text-ink',
        className,
      )}
      {...props}
    />
  );
});

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement>;

/** Multi-line text field with the same look as Input. */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, rows = 3, ...props },
  ref,
) {
  return <textarea ref={ref} rows={rows} className={clsx(fieldClasses, 'min-h-16 py-2 leading-5', className)} {...props} />;
});

export interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  /** Shown at the right edge while the field is empty, for example <Kbd>/</Kbd>. */
  hint?: ReactNode;
  /** Classes for the wrapper (width, margins). `className` goes on the <input>. */
  wrapperClassName?: string;
}

/**
 * Rounded search field with a magnifier icon. Defaults to the placeholder and accessible name
 * "Search". The fill is translucent; pass `className="bg-bg"` to sit it on the grey canvas.
 */
export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { className, wrapperClassName, hint, placeholder = 'Search', value, ...props },
  ref,
) {
  const empty = value === undefined || value === null || String(value) === '';
  return (
    <span className={clsx('relative flex w-full min-w-0 items-center', wrapperClassName)}>
      <Search aria-hidden="true" className="pointer-events-none absolute left-3 size-3.5 text-muted" />
      <input
        ref={ref}
        type="search"
        aria-label={props['aria-label'] ?? (props['aria-labelledby'] ? undefined : placeholder)}
        placeholder={placeholder}
        value={value}
        className={clsx(
          fieldClasses,
          'h-8 rounded-full py-1.5 pl-8',
          hint ? 'pr-9' : 'pr-3',
          className,
        )}
        {...props}
      />
      {hint && empty ? (
        <span aria-hidden="true" className="pointer-events-none absolute right-2 flex items-center">
          {hint}
        </span>
      ) : null}
    </span>
  );
});

export default Input;
