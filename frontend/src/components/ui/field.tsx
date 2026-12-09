import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { Label } from './label';

export interface FieldProps {
  label: ReactNode;
  /** Short help text under the control. */
  hint?: ReactNode;
  /** Error message; marks the control aria-invalid. */
  error?: ReactNode;
  /** id for the control. Generated when omitted and the child has no id. */
  htmlFor?: string;
  required?: boolean;
  className?: string;
  /** One form control (Input, Textarea, NativeSelect, Switch...). It receives id and aria props. */
  children: ReactNode;
}

/** Label + control + hint/error, wired together with id / aria-describedby / aria-invalid. */
export function Field({ label, hint, error, htmlFor, required, className, children }: FieldProps) {
  const autoId = useId();
  const child = isValidElement(children) ? (children as ReactElement<Record<string, unknown>>) : null;
  const id = htmlFor ?? (child?.props.id as string | undefined) ?? `${autoId}-field`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [child?.props['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined;

  const control = child
    ? cloneElement(child, {
        id,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : child.props['aria-invalid'],
        required: required ?? child.props.required,
      })
    : children;

  return (
    <div className={clsx('flex flex-col gap-1.5', className)}>
      <Label htmlFor={id}>
        {label}
        {required ? <span className="ml-0.5 text-rec" aria-hidden="true">*</span> : null}
      </Label>
      {control}
      {hint && !error ? (
        <p id={hintId} className="text-small text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-small text-rec">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export default Field;
