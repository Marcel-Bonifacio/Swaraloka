import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { clsx } from 'clsx';
import { Spinner } from '@/components/ui/spinner';

export interface EditableTitleProps {
  title: string;
  /**
   * Called with the trimmed new title when the user confirms (Enter or leaving the field).
   * Return false to keep the field open, for example when saving failed.
   */
  onSave: (title: string) => Promise<boolean | void> | boolean | void;
  /** Accessible name of the input, and the tooltip of the title. */
  label?: string;
  className?: string;
  disabled?: boolean;
}

/**
 * The meeting title in display size, editable in place: click to edit, Enter saves, Escape
 * cancels. An empty title shows "Untitled".
 */
export function EditableTitle({
  title,
  onSave,
  label = 'Rename meeting',
  className,
  disabled = false,
}: EditableTitleProps) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const finishedRef = useRef(false);
  const savingRef = useRef(false);
  const hintId = useId();
  const shown = title.trim() || 'Untitled';

  useEffect(() => {
    if (!editing) setValue(title);
  }, [title, editing]);

  useEffect(() => {
    if (editing) {
      finishedRef.current = false;
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const close = () => {
    finishedRef.current = true;
    setEditing(false);
    requestAnimationFrame(() => buttonRef.current?.focus());
  };

  const commit = async () => {
    if (finishedRef.current || savingRef.current) return;
    const next = value.trim();
    if (next === title.trim()) {
      close();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const result = await onSave(next);
      if (result === false) {
        inputRef.current?.focus();
        return;
      }
      close();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setValue(title);
      close();
    }
  };

  if (editing) {
    return (
      <div className={clsx('flex min-w-0 flex-1 items-center gap-2', className)}>
        <input
          ref={inputRef}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => void commit()}
          readOnly={saving}
          aria-busy={saving}
          aria-label={label}
          placeholder="Untitled"
          maxLength={300}
          className={clsx(
            '-mx-1.5 h-[42px] min-w-0 flex-1 rounded-control border-0 border-b border-border bg-transparent px-1.5',
            'text-display text-ink outline-none placeholder:text-muted focus:border-ink focus-visible:outline-none',
          )}
        />
        {saving && <Spinner size={16} label="Saving title" />}
      </div>
    );
  }

  if (disabled) {
    return (
      <h1 className={clsx('min-w-0 flex-1 truncate text-display text-ink', className)} title={shown}>
        {shown}
      </h1>
    );
  }

  return (
    <h1 className={clsx('flex min-w-0 flex-1', className)}>
      <button
        ref={buttonRef}
        type="button"
        title={label}
        aria-describedby={hintId}
        onClick={() => setEditing(true)}
        className={clsx(
          '-mx-1.5 min-w-0 max-w-full truncate rounded-control px-1.5 text-left text-display',
          'transition-colors duration-150 ease-out hover:bg-fill',
          title.trim() ? 'text-ink' : 'text-muted',
        )}
      >
        {shown}
      </button>
      <span id={hintId} className="sr-only">
        {label}
      </span>
    </h1>
  );
}

export default EditableTitle;
