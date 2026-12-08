import {
  Children,
  cloneElement,
  forwardRef,
  isValidElement,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefCallback,
} from 'react';
import { clsx } from 'clsx';

/** Combine several refs into one callback ref. */
export function composeRefs<T>(...refs: Array<Ref<T> | undefined>): RefCallback<T> {
  return (node) => {
    for (const ref of refs) {
      if (typeof ref === 'function') ref(node);
      else if (ref && typeof ref === 'object') (ref as { current: T | null }).current = node;
    }
  };
}

type AnyProps = Record<string, unknown>;

/** Merge slot props into child props: handlers are chained (child first), classes joined, styles merged. */
export function mergeProps(slotProps: AnyProps, childProps: AnyProps): AnyProps {
  const merged: AnyProps = { ...slotProps };
  for (const key of Object.keys(childProps)) {
    const slotValue = slotProps[key];
    const childValue = childProps[key];
    if (/^on[A-Z]/.test(key) && typeof slotValue === 'function' && typeof childValue === 'function') {
      merged[key] = (...args: unknown[]) => {
        (childValue as (...a: unknown[]) => unknown)(...args);
        (slotValue as (...a: unknown[]) => unknown)(...args);
      };
    } else if (key === 'className') {
      merged[key] = clsx(slotValue as string, childValue as string);
    } else if (key === 'style') {
      merged[key] = { ...(slotValue as object), ...(childValue as object) };
    } else if (childValue !== undefined) {
      merged[key] = childValue;
    }
  }
  return merged;
}

/**
 * Renders its only child with the slot's props merged in (the `asChild` pattern).
 * Used by triggers so `<TooltipTrigger asChild><button/></TooltipTrigger>` keeps the button.
 */
export const Slot = forwardRef<HTMLElement, HTMLAttributes<HTMLElement> & { children?: ReactNode }>(
  function Slot({ children, ...slotProps }, forwardedRef) {
    const child = Children.only(children);
    if (!isValidElement(child)) return null;
    const element = child as ReactElement<AnyProps> & { ref?: Ref<HTMLElement> };
    return cloneElement(element, {
      ...mergeProps(slotProps as AnyProps, element.props),
      ref: composeRefs(forwardedRef, element.ref),
    } as AnyProps);
  },
);

/**
 * Drop default classes whose group the caller already set, so callers can override
 * (for example a `p-0` className replaces the default `p-6`). Groups are regexes.
 */
export function withDefaults(
  defaults: Array<[classes: string, overriddenBy: RegExp]>,
  className?: string,
): string {
  const kept = defaults
    .filter(([, pattern]) => !className || !pattern.test(className))
    .map(([classes]) => classes);
  return clsx(kept, className);
}
