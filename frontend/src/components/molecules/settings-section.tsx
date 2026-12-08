import { forwardRef, useId, type HTMLAttributes, type MouseEventHandler, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { ChevronRight } from 'lucide-react';

/*
 * Grouped lists in the style of macOS System Settings.
 *
 *   <SettingsSection title="Recording" description="Optional one-sentence description.">
 *     <SettingsRow label="Save audio" description="Keep the audio file after a recording stops." control={<Switch />} />
 *     <SettingsRow label="Folder" control={<Button variant="secondary" size="sm">Open</Button>} />
 *     <SettingsRow label="Microphone" value="MacBook Pro Microphone" onClick={openPicker} />
 *   </SettingsSection>
 *
 * - SettingsSection: the title (13px semibold) and optional description (12px --muted) above
 *   one group. `card={false}` renders the children without the group background.
 * - SettingsGroup: the grey rounded group (12px radius). Rows are separated by hairlines inset
 *   16px from the left (the `.grouped-list` class in globals.css). Use it directly for a group
 *   without a title.
 * - SettingsRow: 44px minimum height, 16px padding, label left, control right. With `onClick`
 *   the whole row is a button (then `control`/`value` must not be interactive); a chevron shows.
 */

export interface SettingsSectionProps {
  title: ReactNode;
  description?: ReactNode;
  /** Small control shown at the right of the title (for example a Refresh or Open folder button). */
  actions?: ReactNode;
  /** Render the children inside a grouped list (default true). */
  card?: boolean;
  className?: string;
  children?: ReactNode;
}

/** A titled group of settings rows. */
export function SettingsSection({ title, description, actions, card = true, className, children }: SettingsSectionProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className={clsx('flex flex-col gap-2', className)}>
      <div className="flex items-end justify-between gap-4 px-1">
        <div className="min-w-0">
          <h3 id={headingId} className="text-footnote font-semibold text-ink">
            {title}
          </h3>
          {description ? <p className="mt-0.5 text-small text-muted">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      {children ? (
        card ? (
          <SettingsGroup>{children}</SettingsGroup>
        ) : (
          <div className="flex flex-col gap-3">{children}</div>
        )
      ) : null}
    </section>
  );
}

/** The grey rounded group that holds settings rows, with inset hairlines between them. */
export const SettingsGroup = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function SettingsGroup(
  { className, ...props },
  ref,
) {
  return <div ref={ref} className={clsx('grouped-list', className)} {...props} />;
});

export interface SettingsRowProps {
  /** Row label (14px --ink). When `htmlFor` is set it becomes a <label> for that control. */
  title?: ReactNode;
  /** Same as `title`. */
  label?: ReactNode;
  /** One sentence under the label (12px --muted). */
  description?: ReactNode;
  /** The control on the right (Switch, Segmented, button...). */
  control?: ReactNode;
  /** Quiet --muted text on the right, for example the current choice of a row that opens a picker. */
  value?: ReactNode;
  htmlFor?: string;
  /** Makes the whole row a button with a trailing chevron. */
  onClick?: MouseEventHandler<HTMLButtonElement>;
  disabled?: boolean;
  /** Show the trailing chevron on a clickable row (default true). */
  chevron?: boolean;
  /** Extra content under the label row (for example a path or a list). */
  children?: ReactNode;
  className?: string;
}

/** One row of a grouped list: label and description on the left, a control on the right. */
export function SettingsRow({
  title,
  label,
  description,
  control,
  value,
  htmlFor,
  onClick,
  disabled,
  chevron = true,
  children,
  className,
}: SettingsRowProps) {
  const descriptionId = useId();
  const text = label ?? title;

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-describedby={description ? descriptionId : undefined}
        className={clsx(
          'flex min-h-11 w-full items-center gap-4 px-4 py-2.5 text-left first:rounded-t-card last:rounded-b-card',
          'transition-colors duration-150 ease-out hover:bg-fill disabled:pointer-events-none disabled:opacity-40',
          className,
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block text-body text-ink">{text}</span>
          {description ? (
            <span id={descriptionId} className="mt-0.5 block text-small text-muted">
              {description}
            </span>
          ) : null}
        </span>
        {value !== undefined && value !== null ? (
          <span className="min-w-0 max-w-[50%] truncate text-body text-muted">{value}</span>
        ) : null}
        {control ? <span className="flex shrink-0 items-center gap-2">{control}</span> : null}
        {chevron ? <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" /> : null}
      </button>
    );
  }

  const Label = htmlFor ? 'label' : 'div';
  return (
    <div className={clsx('flex min-h-11 flex-col justify-center gap-3 px-4 py-2.5', className)}>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <Label {...(htmlFor ? { htmlFor } : {})} className="block text-body text-ink">
            {text}
          </Label>
          {description ? (
            <p id={descriptionId} className="mt-0.5 text-small text-muted">
              {description}
            </p>
          ) : null}
        </div>
        {value !== undefined && value !== null ? (
          <span className="min-w-0 max-w-[50%] truncate text-body text-muted">{value}</span>
        ) : null}
        {control ? <div className="flex shrink-0 items-center gap-2">{control}</div> : null}
      </div>
      {children}
    </div>
  );
}

/** A file-system path shown in monospace, wrapping anywhere. */
export function PathText({ path, placeholder = 'Loading…' }: { path?: string | null; placeholder?: string }) {
  return (
    <p className="break-all font-mono text-small text-muted">
      {path || placeholder}
    </p>
  );
}
