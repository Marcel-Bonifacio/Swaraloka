import { useState } from 'react';
import { clsx } from 'clsx';
import { Input } from '@/components/ui/input';

export interface SecretInputProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Read-only while locked. Omit `onLockedChange` to hide the Edit/Lock button. */
  locked?: boolean;
  onLockedChange?: (locked: boolean) => void;
  disabled?: boolean;
  /** What the secret is, used in button labels ("Show API key"). */
  name?: string;
  /**
   * A key is already saved. Saved keys stay in the system keychain and never come back to
   * this field, so it stays empty and says so; typing replaces the saved key.
   */
  saved?: boolean;
  /** Shown as "Remove" while a key is saved and nothing new is typed. */
  onRemove?: () => void;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  required?: boolean;
  className?: string;
}

const textButton =
  'h-6 rounded-full px-2 text-small font-medium text-ink transition-colors duration-150 ease-out hover:bg-fill ' +
  'disabled:pointer-events-none disabled:opacity-40';

/**
 * Password-style field for API keys: masked by default, with a "Show" text button and an
 * optional lock ("Edit" / "Lock") that keeps a typed key from being edited by accident. The
 * value stays in memory only; saving goes through the caller's native command, which puts it
 * in the system keychain. Saved keys are never read back: `saved` shows that one exists.
 */
export function SecretInput({
  id,
  value,
  onChange,
  placeholder,
  locked = false,
  onLockedChange,
  disabled,
  name = 'API key',
  saved = false,
  onRemove,
  className,
  ...aria
}: SecretInputProps) {
  const [visible, setVisible] = useState(false);
  const hasValue = value.trim().length > 0;
  const showLock = Boolean(onLockedChange) && hasValue;
  const showRemove = saved && !hasValue && Boolean(onRemove);

  return (
    <div className={clsx('relative w-full', className)}>
      <Input
        id={id}
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        readOnly={locked}
        disabled={disabled}
        placeholder={saved && !hasValue ? 'Key saved' : placeholder}
        autoComplete="off"
        spellCheck={false}
        className={clsx('font-mono', showLock ? 'pr-[6.5rem]' : 'pr-16', locked && 'text-muted', saved && !hasValue && 'placeholder:font-sans')}
        {...aria}
      />
      <div className="absolute inset-y-0 right-1 flex items-center gap-0.5">
        {showRemove ? (
          <button
            type="button"
            className={textButton}
            aria-label={`Remove saved ${name}`}
            onClick={onRemove}
            disabled={disabled}
          >
            Remove
          </button>
        ) : (
          <button
            type="button"
            className={textButton}
            aria-label={visible ? `Hide ${name}` : `Show ${name}`}
            aria-pressed={visible}
            onClick={() => setVisible((v) => !v)}
            disabled={disabled || !hasValue}
          >
            {visible ? 'Hide' : 'Show'}
          </button>
        )}
        {showLock ? (
          <button
            type="button"
            className={textButton}
            aria-label={locked ? `Edit ${name}` : `Lock ${name}`}
            title={locked ? 'Unlock to edit' : 'Lock to prevent edits'}
            onClick={() => onLockedChange?.(!locked)}
            disabled={disabled}
          >
            {locked ? 'Edit' : 'Lock'}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export default SecretInput;
