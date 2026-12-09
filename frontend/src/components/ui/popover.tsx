import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import { Slot, composeRefs, withDefaults } from './slot';
import { useControllableOpen } from './dialog';
import { FloatingPortal, useAnchoredPosition, useDismiss, type Align, type Side } from './floating';

/* Small floating panel anchored to its trigger. Closes on outside click and Escape. */

interface PopoverContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  triggerRef: React.MutableRefObject<HTMLElement | null>;
  contentRef: React.MutableRefObject<HTMLElement | null>;
  id: string;
}

const PopoverContext = createContext<PopoverContextValue | null>(null);

function usePopoverContext(component: string) {
  const ctx = useContext(PopoverContext);
  if (!ctx) throw new Error(`<${component}> must be used inside <Popover>`);
  return ctx;
}

export interface PopoverProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Accepted for compatibility. */
  modal?: boolean;
  children?: ReactNode;
}

export function Popover({ open, defaultOpen = false, onOpenChange, children }: PopoverProps) {
  const [isOpen, setOpen] = useControllableOpen(open, defaultOpen, onOpenChange);
  const triggerRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const id = useId();
  return (
    <PopoverContext.Provider value={{ open: isOpen, setOpen, triggerRef, contentRef, id }}>
      {children}
    </PopoverContext.Provider>
  );
}

export interface PopoverTriggerProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  asChild?: boolean;
}

export const PopoverTrigger = forwardRef<HTMLButtonElement, PopoverTriggerProps>(function PopoverTrigger(
  { asChild, onClick, ...props },
  ref,
) {
  const ctx = usePopoverContext('PopoverTrigger');
  const triggerProps = {
    ...props,
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': ctx.open,
    'aria-controls': ctx.open ? ctx.id : undefined,
    'data-state': ctx.open ? 'open' : 'closed',
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      onClick?.(event);
      if (!event.defaultPrevented) ctx.setOpen(!ctx.open);
    },
  };
  const mergedRef = composeRefs<HTMLButtonElement>(ref, (node) => {
    ctx.triggerRef.current = node;
  });
  if (asChild) return <Slot ref={mergedRef as React.Ref<HTMLElement>} {...triggerProps} />;
  return <button ref={mergedRef} type="button" {...triggerProps} />;
});

/** Optional: position the content against this element instead of the trigger. */
export const PopoverAnchor = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function PopoverAnchor(
  props,
  ref,
) {
  const ctx = usePopoverContext('PopoverAnchor');
  return (
    <div
      ref={composeRefs<HTMLDivElement>(ref, (node) => {
        ctx.triggerRef.current = node;
      })}
      {...props}
    />
  );
});

export interface PopoverContentProps extends HTMLAttributes<HTMLDivElement> {
  side?: Side;
  align?: Align;
  sideOffset?: number;
  /** Move focus into the panel when it opens (default true). */
  autoFocus?: boolean;
}

export const PopoverContent = forwardRef<HTMLDivElement, PopoverContentProps>(function PopoverContent(
  { side = 'bottom', align = 'center', sideOffset = 6, autoFocus = true, className, children, ...props },
  ref,
) {
  const ctx = usePopoverContext('PopoverContent');
  const { open, setOpen, triggerRef, contentRef } = ctx;
  const { style } = useAnchoredPosition(triggerRef, contentRef, open, { side, align, sideOffset });
  const close = useCallback(() => setOpen(false), [setOpen]);
  useDismiss(open, close, [triggerRef, contentRef]);

  // Focus the first focusable element on open; return focus to the trigger on close.
  useEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    if (autoFocus) {
      const first = contentRef.current?.querySelector<HTMLElement>(
        'input, textarea, select, button, [href], [tabindex]:not([tabindex="-1"])',
      );
      (first ?? contentRef.current)?.focus({ preventScroll: true });
    }
    return () => {
      const active = document.activeElement;
      if (!active || active === document.body || contentRef.current?.contains(active)) {
        trigger?.focus({ preventScroll: true });
      }
    };
  }, [open, autoFocus, triggerRef, contentRef]);

  if (!open) return null;
  return (
    <FloatingPortal anchor={triggerRef.current}>
      <div
        ref={composeRefs<HTMLDivElement>(ref, (node) => {
          contentRef.current = node;
        })}
        id={ctx.id}
        role="dialog"
        tabIndex={-1}
        data-state="open"
        style={style}
        className={withDefaults(
          [
            ['z-[1000] rounded-card text-text outline-none', /^$/],
            ['w-72', /(^|\s)w-/],
            ['p-4', /(^|\s)p-\S/],
            ['border border-[color:var(--raised-border)]', /(^|\s)border-0(\s|$)/],
            // --raised: white in light, #1C1C1E in dark. Light uses a shadow, dark a hairline.
            ['bg-raised', /(^|\s)bg-/],
            ['shadow-pop', /(^|\s)shadow-/],
          ],
          className,
        )}
        {...props}
      >
        {children}
      </div>
    </FloatingPortal>
  );
});

export default Popover;
