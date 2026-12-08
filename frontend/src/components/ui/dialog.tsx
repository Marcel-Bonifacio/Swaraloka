import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import { clsx } from 'clsx';
import { X } from 'lucide-react';
import { Slot, composeRefs, withDefaults } from './slot';
import { pushModal, removeModal } from './top-layer';

/* ------------------------------------------------------------------------------------------------
 * Dialog built on the native <dialog> element (showModal): focus is trapped by the browser,
 * the page behind is inert, Escape and a click on the backdrop close it, and focus returns to
 * the element that had it before the dialog opened.
 * ----------------------------------------------------------------------------------------------*/

interface DialogContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  titleId: string;
  descriptionId: string;
  hasDescription: boolean;
  setHasDescription: (value: boolean) => void;
}

const DialogContext = createContext<DialogContextValue | null>(null);

function useDialogContext(component: string): DialogContextValue {
  const ctx = useContext(DialogContext);
  if (!ctx) throw new Error(`<${component}> must be used inside <Dialog>`);
  return ctx;
}

/** Controlled (`open` + `onOpenChange`) or uncontrolled (`defaultOpen`) open state. */
export function useControllableOpen(
  open: boolean | undefined,
  defaultOpen: boolean,
  onOpenChange?: (open: boolean) => void,
): [boolean, (open: boolean) => void] {
  const [internal, setInternal] = useState(defaultOpen);
  const isControlled = open !== undefined;
  const value = isControlled ? open : internal;
  const onChangeRef = useRef(onOpenChange);
  onChangeRef.current = onOpenChange;
  const setValue = useCallback(
    (next: boolean) => {
      if (!isControlled) setInternal(next);
      onChangeRef.current?.(next);
    },
    [isControlled],
  );
  return [value, setValue];
}

export interface DialogProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Accepted for compatibility; dialogs are always modal. */
  modal?: boolean;
  children?: ReactNode;
  [key: `aria-${string}`]: unknown;
}

export function Dialog({ open, defaultOpen = false, onOpenChange, children }: DialogProps) {
  const [isOpen, setOpen] = useControllableOpen(open, defaultOpen, onOpenChange);
  const id = useId();
  const [hasDescription, setHasDescription] = useState(false);
  return (
    <DialogContext.Provider
      value={{
        open: isOpen,
        setOpen,
        titleId: `${id}-title`,
        descriptionId: `${id}-description`,
        hasDescription,
        setHasDescription,
      }}
    >
      {children}
    </DialogContext.Provider>
  );
}

export interface DialogTriggerProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  asChild?: boolean;
}

export const DialogTrigger = forwardRef<HTMLButtonElement, DialogTriggerProps>(function DialogTrigger(
  { asChild, onClick, ...props },
  ref,
) {
  const { open, setOpen } = useDialogContext('DialogTrigger');
  const triggerProps = {
    ...props,
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': open,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      onClick?.(event);
      if (!event.defaultPrevented) setOpen(true);
    },
  };
  if (asChild) return <Slot ref={ref} {...triggerProps} />;
  return <button ref={ref} type="button" {...triggerProps} />;
});

export interface DialogCloseProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  asChild?: boolean;
}

export const DialogClose = forwardRef<HTMLButtonElement, DialogCloseProps>(function DialogClose(
  { asChild, onClick, ...props },
  ref,
) {
  const { setOpen } = useDialogContext('DialogClose');
  const closeProps = {
    ...props,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      onClick?.(event);
      if (!event.defaultPrevented) setOpen(false);
    },
  };
  if (asChild) return <Slot ref={ref} {...closeProps} />;
  return <button ref={ref} type="button" {...closeProps} />;
});

export interface DialogContentProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onCancel'> {
  /** Show the X button in the top-right corner (default true). Turn it off when the dialog has a Cancel button. */
  showCloseButton?: boolean;
  /** Called on Escape; call event.preventDefault() to keep the dialog open. */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** Called on a pointer down on the backdrop; preventDefault() keeps the dialog open. */
  onPointerDownOutside?: (event: PointerEvent) => void;
  /** Same as onPointerDownOutside (older name). */
  onInteractOutside?: (event: Event) => void;
  /** Accepted for compatibility; focus goes to the first focusable element. */
  onOpenAutoFocus?: (event: Event) => void;
  /** Extra classes for the <dialog> element itself (positioning, width of the frame). */
  dialogClassName?: string;
  /** Internal: used by Sheet to place the panel. */
  placement?: 'center' | 'left' | 'right' | 'top' | 'bottom';
}

const PLACEMENT_DIALOG: Record<NonNullable<DialogContentProps['placement']>, string> = {
  center: 'm-auto w-full max-w-[calc(100vw-2rem)] max-h-[calc(100vh-2rem)]',
  right: 'ml-auto mr-0 my-0 h-full max-h-full w-full max-w-sm',
  left: 'mr-auto ml-0 my-0 h-full max-h-full w-full max-w-sm',
  top: 'mt-0 mb-auto mx-0 w-full max-w-full',
  bottom: 'mb-0 mt-auto mx-0 w-full max-w-full',
};

export const DialogContent = forwardRef<HTMLDivElement, DialogContentProps>(function DialogContent(
  {
    className,
    children,
    showCloseButton = true,
    onEscapeKeyDown,
    onPointerDownOutside,
    onInteractOutside,
    onOpenAutoFocus: _onOpenAutoFocus,
    dialogClassName,
    placement = 'center',
    ...props
  },
  ref,
) {
  const ctx = useDialogContext('DialogContent');
  if (!ctx.open) return null;
  return (
    <OpenDialog
      ref={ref}
      ctx={ctx}
      className={className}
      dialogClassName={dialogClassName}
      placement={placement}
      showCloseButton={showCloseButton}
      onEscapeKeyDown={onEscapeKeyDown}
      onPointerDownOutside={onPointerDownOutside}
      onInteractOutside={onInteractOutside}
      panelProps={props}
    >
      {children}
    </OpenDialog>
  );
});

interface OpenDialogProps {
  ctx: DialogContextValue;
  className?: string;
  dialogClassName?: string;
  placement: NonNullable<DialogContentProps['placement']>;
  showCloseButton: boolean;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onPointerDownOutside?: (event: PointerEvent) => void;
  onInteractOutside?: (event: Event) => void;
  panelProps: HTMLAttributes<HTMLDivElement>;
  children?: ReactNode;
}

const OpenDialog = forwardRef<HTMLDivElement, OpenDialogProps>(function OpenDialog(
  {
    ctx,
    className,
    dialogClassName,
    placement,
    showCloseButton,
    onEscapeKeyDown,
    onPointerDownOutside,
    onInteractOutside,
    panelProps,
    children,
  },
  ref,
) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const handlers = useRef({ onEscapeKeyDown, onPointerDownOutside, onInteractOutside, setOpen: ctx.setOpen });
  handlers.current = { onEscapeKeyDown, onPointerDownOutside, onInteractOutside, setOpen: ctx.setOpen };

  // Bumped when the browser closes the dialog natively; see the 'close' listener below.
  const [nativeCloseCount, setNativeCloseCount] = useState(0);

  // Open as a modal on mount; restore focus to the previously focused element on unmount.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    if (!dialog.open) {
      try {
        dialog.showModal();
        // The Toaster moves into the topmost modal so toasts stay clickable above the backdrop.
        pushModal(dialog);
      } catch {
        dialog.setAttribute('open', '');
      }
    }
    return () => {
      removeModal(dialog);
      if (dialog.open) dialog.close();
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    // Escape is handled in onKeyDown below; never let the browser close the dialog by itself.
    const onCancel = (event: Event) => event.preventDefault();
    // The browser can still close the dialog itself (Chromium: a repeated Escape while focus is
    // outside the dialog makes the cancel event non-cancelable). Ask the parent to close; if it
    // refuses (busy dialogs do), this component re-renders and the effect below shows the dialog
    // again. If it accepts, the component unmounts in the same render and nothing reopens.
    const onClose = () => {
      if (!dialog.isConnected) return;
      handlers.current.setOpen(false);
      setNativeCloseCount((count) => count + 1);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target !== dialog) return;
      // The pointer is on the dialog box itself, outside the panel: the backdrop area.
      handlers.current.onPointerDownOutside?.(event);
      handlers.current.onInteractOutside?.(event);
      if (!event.defaultPrevented) handlers.current.setOpen(false);
    };

    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onClose);
    dialog.addEventListener('pointerdown', onPointerDown);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onClose);
      dialog.removeEventListener('pointerdown', onPointerDown);
    };
  }, []);

  // Still open in React after a native close: show the dialog again so state and screen agree.
  useEffect(() => {
    if (nativeCloseCount === 0) return;
    const dialog = dialogRef.current;
    if (!dialog || !dialog.isConnected || dialog.open) return;
    try {
      dialog.showModal();
      pushModal(dialog);
    } catch {
      dialog.setAttribute('open', '');
    }
  }, [nativeCloseCount]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={ctx.titleId}
      aria-describedby={ctx.hasDescription ? ctx.descriptionId : undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        // Ask the caller first; a caller that calls preventDefault() keeps the dialog open.
        handlers.current.onEscapeKeyDown?.(event.nativeEvent);
        const kept = event.nativeEvent.defaultPrevented;
        event.preventDefault();
        event.stopPropagation();
        if (!kept) handlers.current.setOpen(false);
      }}
      className={clsx(
        // The backdrop colour comes from `dialog::backdrop` in globals.css (no blur).
        'bg-transparent p-0 text-text overflow-visible',
        PLACEMENT_DIALOG[placement],
        dialogClassName,
      )}
    >
      <div
        ref={ref}
        role="document"
        {...panelProps}
        className={withDefaults(
          [
            ['relative text-text', /^$/],
            // --raised: white in light, #1C1C1E in dark. Light uses a shadow, dark a hairline.
            ['bg-raised', /(^|\s)bg-/],
            ['border border-transparent dark:border-border', /(^|\s)border-(0|none)(\s|$)/],
            ['shadow-pop', /(^|\s)shadow-/],
            [placement === 'center' ? 'mx-auto w-full rounded-dialog' : 'h-full w-full', /(^|\s)(w-|rounded)/],
            [placement === 'center' ? 'max-w-[560px]' : '', /(^|\s)([a-z]+:)?max-w-/],
            ['p-6', /(^|\s)([a-z]+:)?p-\S/],
            ['grid gap-4', /(^|\s)([a-z]+:)?(flex|grid|block)(\s|$)/],
            ['max-h-[calc(100vh-2rem)] overflow-y-auto', /(^|\s)([a-z]+:)?(h-|max-h-)/],
          ],
          className,
        )}
      >
        {children}
        {showCloseButton && (
          <button
            type="button"
            aria-label="Close"
            title="Close"
            onClick={() => ctx.setOpen(false)}
            className="absolute right-4 top-4 inline-flex size-7 items-center justify-center rounded-full text-muted transition-colors duration-150 ease-out hover:bg-fill hover:text-ink"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </dialog>
  );
});

export function DialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={clsx('flex flex-col gap-1.5 pr-8 text-left', className)} {...props} />;
}

export function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={clsx('flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:items-center sm:justify-end', className)}
      {...props}
    />
  );
}

export const DialogTitle = forwardRef<HTMLHeadingElement, HTMLAttributes<HTMLHeadingElement>>(
  function DialogTitle({ className, ...props }, ref) {
    const ctx = useContext(DialogContext);
    return (
      <h2
        ref={ref}
        id={ctx?.titleId}
        className={clsx('text-headline text-ink', className)}
        {...props}
      />
    );
  },
);

export const DialogDescription = forwardRef<HTMLParagraphElement, HTMLAttributes<HTMLParagraphElement>>(
  function DialogDescription({ className, ...props }, ref) {
    const ctx = useContext(DialogContext);
    const setHasDescription = ctx?.setHasDescription;
    useEffect(() => {
      if (!setHasDescription) return;
      setHasDescription(true);
      return () => setHasDescription(false);
    }, [setHasDescription]);
    return (
      <p
        ref={composeRefs(ref)}
        id={ctx?.descriptionId}
        className={clsx('text-body text-muted', className)}
        {...props}
      />
    );
  },
);

/** Kept for API compatibility: <dialog> renders in the top layer, so no portal is needed. */
export function DialogPortal({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}

/** Kept for API compatibility: the native ::backdrop is the overlay. */
export function DialogOverlay(_props: HTMLAttributes<HTMLDivElement>) {
  return null;
}
