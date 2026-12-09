import {
  Children,
  Fragment,
  forwardRef,
  isValidElement,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import { clsx } from 'clsx';
import { ChevronDown } from 'lucide-react';
import { fieldClasses } from './input';

/* ------------------------------------------------------------------------------------------------
 * Select renders a native <select>. Two ways to use it:
 *
 * 1. NativeSelect: a styled <select> for new code.
 *      <NativeSelect value={v} onChange={e => setV(e.target.value)}>
 *        <option value="a">A</option>
 *      </NativeSelect>
 *
 * 2. The compound API kept from the old kit (existing screens use it):
 *      <Select value={v} onValueChange={setV} disabled={d}>
 *        <SelectTrigger id="x" className="w-full"><SelectValue placeholder="Pick one" /></SelectTrigger>
 *        <SelectContent>
 *          <SelectItem value="a">A</SelectItem>
 *          <SelectGroup><SelectLabel>Group</SelectLabel><SelectItem value="b">B</SelectItem></SelectGroup>
 *        </SelectContent>
 *      </Select>
 *    Select reads its children and renders one native <select>; option labels are plain text.
 * ----------------------------------------------------------------------------------------------*/

export interface NativeSelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  /** Classes for the wrapper (width, margins). `className` goes on the <select>. */
  wrapperClassName?: string;
}

export const NativeSelect = forwardRef<HTMLSelectElement, NativeSelectProps>(function NativeSelect(
  { className, wrapperClassName, children, ...props },
  ref,
) {
  return (
    <span className={clsx('relative inline-flex w-full min-w-0 items-center', wrapperClassName)}>
      <select
        ref={ref}
        className={clsx(fieldClasses, 'h-8 cursor-pointer appearance-none truncate py-1 pr-8', className)}
        {...props}
      >
        {children}
      </select>
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2.5 size-3.5 text-muted" />
    </span>
  );
});

/** Flatten React children to plain text (native <option> can only hold text). */
export function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return '';
}

type AnyElement = ReactElement<Record<string, unknown>>;

function elements(children: ReactNode): AnyElement[] {
  const out: AnyElement[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    if (child.type === Fragment) out.push(...elements((child.props as { children?: ReactNode }).children));
    else out.push(child as AnyElement);
  });
  return out;
}

export interface SelectItemProps {
  value: string;
  disabled?: boolean;
  children?: ReactNode;
  className?: string;
}

/** One option. Renders a native <option> (text only). */
export function SelectItem({ value, disabled, children }: SelectItemProps) {
  return (
    <option value={value} disabled={disabled}>
      {textOf(children)}
    </option>
  );
}

export function SelectLabel(_props: { children?: ReactNode; className?: string }) {
  // Used as the <optgroup> label by SelectGroup.
  return null;
}

export function SelectGroup({ children }: { children?: ReactNode; className?: string }) {
  const items = elements(children);
  const label = items.find((el) => el.type === SelectLabel);
  const rest = items.filter((el) => el.type !== SelectLabel);
  if (!label) return <>{rest}</>;
  return <optgroup label={textOf(label.props.children as ReactNode)}>{rest}</optgroup>;
}

export function SelectSeparator(_props: { className?: string }) {
  return null;
}

export interface SelectTriggerProps extends Omit<HTMLAttributes<HTMLElement>, 'size'> {
  id?: string;
  size?: 'sm' | 'default';
  children?: ReactNode;
}

/** Holds the id/className/aria props for the native <select>; renders nothing by itself. */
export function SelectTrigger(_props: SelectTriggerProps) {
  return null;
}

export function SelectValue(_props: { placeholder?: string; children?: ReactNode }) {
  return null;
}

export function SelectContent(_props: { children?: ReactNode; className?: string; position?: string }) {
  return null;
}

export interface SelectProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  children?: ReactNode;
}

function collectValues(nodes: ReactNode, into: Set<string>) {
  for (const el of elements(nodes)) {
    if (el.type === SelectItem) into.add(String(el.props.value));
    else if (el.type === SelectGroup) collectValues(el.props.children as ReactNode, into);
  }
}

export function Select({ value, defaultValue, onValueChange, disabled, required, name, children }: SelectProps) {
  const parts = elements(children);
  const trigger = parts.find((el) => el.type === SelectTrigger);
  const content = parts.find((el) => el.type === SelectContent);
  const triggerProps = (trigger?.props ?? {}) as SelectTriggerProps;
  const { children: triggerChildren, className: triggerClassName, size, ...selectAttrs } = triggerProps;
  const valueEl = elements(triggerChildren).find((el) => el.type === SelectValue);
  const placeholder = valueEl?.props.placeholder as string | undefined;
  const options = content?.props.children as ReactNode;

  const known = new Set<string>();
  collectValues(options, known);
  const current = value ?? undefined;
  // Show the placeholder (or the raw value) when the value matches no option.
  const needsPlaceholder = current === undefined ? defaultValue === undefined : !known.has(current);

  return (
    <NativeSelect
      {...(selectAttrs as NativeSelectProps)}
      name={name}
      required={required}
      disabled={disabled}
      value={current === undefined ? undefined : current}
      defaultValue={current === undefined ? defaultValue ?? '' : undefined}
      onChange={(event) => onValueChange?.(event.target.value)}
      className={clsx(size === 'sm' && 'h-7 text-footnote', triggerClassName)}
    >
      {needsPlaceholder ? (
        <option value={current ?? ''} disabled hidden>
          {placeholder ?? current ?? ''}
        </option>
      ) : null}
      {options}
    </NativeSelect>
  );
}

export default Select;
