import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import { clsx } from 'clsx';
import { Slot, composeRefs } from './slot';
import { FloatingPortal, useAnchoredPosition, type Align, type Side } from './floating';

/* Lightweight tooltip: a small label shown on hover or keyboard focus of the trigger. */

const DelayContext = createContext(300);

interface TooltipContextValue {
  open: boolean;
  show: () => void;
  hide: () => void;
  id: string;
  triggerRef: React.MutableRefObject<HTMLElement | null>;
  disabled: boolean;
}

const TooltipContext = createContext<TooltipContextValue | null>(null);

export interface TooltipProviderProps {
  /** Hover delay in ms before a tooltip opens. Default 300. */
  delayDuration?: number;
  skipDelayDuration?: number;
  children?: ReactNode;
}

export function TooltipProvider({ delayDuration = 300, children }: TooltipProviderProps) {
  return <DelayContext.Provider value={delayDuration}>{children}</DelayContext.Provider>;
}

export interface TooltipProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  delayDuration?: number;
  /** Never show the tooltip (useful when the trigger already shows the same text). */
  disabled?: boolean;
  children?: ReactNode;
}

export function Tooltip({ open, defaultOpen = false, onOpenChange, delayDuration, disabled = false, children }: TooltipProps) {
  const providerDelay = useContext(DelayContext);
  const delay = delayDuration ?? providerDelay;
  const [internal, setInternal] = useState(defaultOpen);
  const isOpen = (open ?? internal) && !disabled;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const id = useId();

  const setOpen = useCallback(
    (next: boolean) => {
      if (open === undefined) setInternal(next);
      onOpenChange?.(next);
    },
    [open, onOpenChange],
  );

  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const show = useCallback(() => {
    clear();
    timer.current = setTimeout(() => setOpen(true), delay);
  }, [delay, setOpen]);
  const hide = useCallback(() => {
    clear();
    setOpen(false);
  }, [setOpen]);

  useEffect(() => clear, []);

  return (
    <TooltipContext.Provider value={{ open: isOpen, show, hide, id, triggerRef, disabled }}>
      {children}
    </TooltipContext.Provider>
  );
}

export interface TooltipTriggerProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  asChild?: boolean;
}

export const TooltipTrigger = forwardRef<HTMLButtonElement, TooltipTriggerProps>(function TooltipTrigger(
  { asChild, ...props },
  ref,
) {
  const ctx = useContext(TooltipContext);
  const triggerProps = {
    ...props,
    'aria-describedby': ctx?.open ? ctx.id : props['aria-describedby'],
    onPointerEnter: () => ctx?.show(),
    onPointerLeave: () => ctx?.hide(),
    onFocus: (event: React.FocusEvent<HTMLButtonElement>) => {
      // Only keyboard focus opens the tooltip.
      if (event.currentTarget.matches?.(':focus-visible')) ctx?.show();
    },
    onBlur: () => ctx?.hide(),
    onPointerDown: () => ctx?.hide(),
    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === 'Escape') ctx?.hide();
    },
  };
  const mergedRef = composeRefs<HTMLButtonElement>(ref, (node) => {
    if (ctx) ctx.triggerRef.current = node;
  });
  if (asChild) return <Slot ref={mergedRef as React.Ref<HTMLElement>} {...triggerProps} />;
  return <button ref={mergedRef} type="button" {...triggerProps} />;
});

export interface TooltipContentProps extends HTMLAttributes<HTMLDivElement> {
  side?: Side;
  align?: Align;
  sideOffset?: number;
  /** Accepted for compatibility. */
  hidden?: boolean;
}

export const TooltipContent = forwardRef<HTMLDivElement, TooltipContentProps>(function TooltipContent(
  { side = 'top', align = 'center', sideOffset = 6, hidden, className, children, ...props },
  ref,
) {
  const ctx = useContext(TooltipContext);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const open = !!ctx?.open && !hidden;
  const { style } = useAnchoredPosition(ctx?.triggerRef ?? { current: null }, contentRef, open, {
    side,
    align,
    sideOffset,
  });
  if (!ctx || !open) return null;
  return (
    <FloatingPortal anchor={ctx.triggerRef.current}>
      <div
        ref={composeRefs(ref, contentRef)}
        id={ctx.id}
        role="tooltip"
        style={style}
        className={clsx(
          'pointer-events-none z-[1000] max-w-xs rounded-[6px] bg-ink px-2 py-1 text-small font-medium text-bg',
          className,
        )}
        {...props}
      >
        {children}
      </div>
    </FloatingPortal>
  );
});

export default Tooltip;
