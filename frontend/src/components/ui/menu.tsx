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
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { clsx } from 'clsx';
import { MoreHorizontal } from 'lucide-react';
import { Slot, composeRefs } from './slot';
import { useControllableOpen } from './dialog';
import { FloatingPortal, useAnchoredPosition, useDismiss, type Align, type Side } from './floating';
import { IconButton } from './icon-button';

/* ------------------------------------------------------------------------------------------------
 * Small dropdown menu (for example the "More" menu next to a meeting title).
 *
 *   <Menu trigger={<Button variant="plain">Standard meeting</Button>}>
 *     <MenuItem onSelect={copyTranscript}>Copy transcript</MenuItem>
 *     <MenuSeparator />
 *     <MenuItem destructive onSelect={askDelete}>Delete meeting…</MenuItem>
 *   </Menu>
 *
 *   // The common case: an icon-only "···" button labelled "More".
 *   <MoreMenu>
 *     <MenuItem onSelect={rename}>Rename</MenuItem>
 *     <MenuItem destructive onSelect={remove}>Delete</MenuItem>
 *   </MoreMenu>
 *
 * `trigger` is one element that accepts a ref, onClick and onKeyDown (Button, IconButton,
 * <button>). Keyboard: Enter/Space/ArrowDown on the trigger opens the menu on the first item,
 * ArrowUp on the last; ArrowUp/ArrowDown/Home/End move, a letter jumps to the next item starting
 * with it, Enter/Space choose, Escape and Tab close and return focus to the trigger. A click
 * outside closes the menu. Items close the menu after `onSelect` unless `keepOpen` is set.
 * Use "…" in an item label when it opens a dialog.
 * ----------------------------------------------------------------------------------------------*/

interface MenuContextValue {
  close: (returnFocus?: boolean) => void;
  focusContent: () => void;
}

const MenuContext = createContext<MenuContextValue | null>(null);

type InitialFocus = 'menu' | 'first' | 'last';

// Plain items and checkable ones (menuitemradio, menuitemcheckbox).
const ITEM_SELECTOR = '[role^="menuitem"]:not([disabled])';

function menuItems(root: HTMLElement | null): HTMLElement[] {
  return root ? Array.from(root.querySelectorAll<HTMLElement>(ITEM_SELECTOR)) : [];
}

export interface MenuProps {
  /** The button that opens the menu. */
  trigger: ReactElement;
  children?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: Side;
  /** Default "start" (left edges aligned). Use "end" for menus at the right of a row. */
  align?: Align;
  sideOffset?: number;
  /** Accessible name of the menu. Defaults to the trigger's name. */
  'aria-label'?: string;
  /** Extra classes for the menu panel (for example a width). */
  className?: string;
}

export function Menu({
  trigger,
  children,
  open,
  defaultOpen = false,
  onOpenChange,
  side = 'bottom',
  align = 'start',
  sideOffset = 4,
  'aria-label': ariaLabel,
  className,
}: MenuProps) {
  const [isOpen, setOpen] = useControllableOpen(open, defaultOpen, onOpenChange);
  const triggerRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const initialFocus = useRef<InitialFocus>('menu');
  const returnFocus = useRef(true);
  const id = useId();
  const triggerId = `${id}-trigger`;
  const menuId = `${id}-menu`;

  const { style } = useAnchoredPosition(triggerRef, contentRef, isOpen, { side, align, sideOffset });

  const openWith = useCallback(
    (focus: InitialFocus) => {
      initialFocus.current = focus;
      setOpen(true);
    },
    [setOpen],
  );

  // Close after a choice (or Tab): focus goes back to the trigger right away, so a dialog opened
  // by the chosen item returns focus to the trigger when it closes.
  const close = useCallback(
    (focusTrigger = true) => {
      returnFocus.current = focusTrigger;
      if (focusTrigger) triggerRef.current?.focus({ preventScroll: true });
      setOpen(false);
    },
    [setOpen],
  );

  // Escape or a click outside: the effect cleanup below decides whether to refocus the trigger
  // (only when focus would otherwise be lost), so a click on another control keeps its focus.
  const dismiss = useCallback(() => {
    returnFocus.current = true;
    setOpen(false);
  }, [setOpen]);
  useDismiss(isOpen, dismiss, [triggerRef, contentRef]);

  // On open: focus the first/last item (keyboard) or the panel itself (pointer).
  // On close: return focus to the trigger unless it already moved somewhere else.
  useEffect(() => {
    if (!isOpen) return;
    returnFocus.current = true;
    const content = contentRef.current;
    const items = menuItems(content);
    const target =
      initialFocus.current === 'first' ? items[0] : initialFocus.current === 'last' ? items[items.length - 1] : undefined;
    (target ?? content)?.focus({ preventScroll: true });
    const trigger = triggerRef.current;
    return () => {
      if (!returnFocus.current) return;
      const active = document.activeElement;
      if (!active || active === document.body || contentRef.current?.contains(active)) {
        trigger?.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = menuItems(contentRef.current);
    if (event.key === 'Tab') {
      event.preventDefault();
      close(true);
      return;
    }
    if (items.length === 0) return;
    const current = items.findIndex((item) => item === document.activeElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length;
    else if (event.key === 'ArrowUp') next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key.length === 1 && /\S/.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      // Typeahead: the next item whose label starts with the typed character.
      const key = event.key.toLowerCase();
      for (let offset = 1; offset <= items.length; offset++) {
        const index = (current + offset + items.length) % items.length;
        if ((items[index].textContent ?? '').trim().toLowerCase().startsWith(key)) {
          next = index;
          break;
        }
      }
      if (next < 0) return;
    } else return;
    event.preventDefault();
    items[next]?.focus({ preventScroll: true });
  };

  const triggerProps = {
    id: (trigger.props as { id?: string }).id ?? triggerId,
    'aria-haspopup': 'menu' as const,
    'aria-expanded': isOpen,
    'aria-controls': isOpen ? menuId : undefined,
    'data-state': isOpen ? 'open' : 'closed',
    onClick: (event: MouseEvent<HTMLElement>) => {
      if (event.defaultPrevented) return;
      if (isOpen) close(true);
      // detail === 0: activated from the keyboard (Enter/Space), so start on the first item.
      else openWith(event.detail === 0 ? 'first' : 'menu');
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.defaultPrevented) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        openWith(event.key === 'ArrowDown' ? 'first' : 'last');
      }
    },
  };

  const triggerElement = trigger as ReactElement & { ref?: React.Ref<HTMLElement> };

  return (
    <MenuContext.Provider
      value={{
        close,
        focusContent: () => contentRef.current?.focus({ preventScroll: true }),
      }}
    >
      <Slot
        ref={composeRefs<HTMLElement>((node) => {
          triggerRef.current = node;
        })}
        {...triggerProps}
      >
        {triggerElement}
      </Slot>
      {isOpen ? (
        <FloatingPortal anchor={triggerRef.current}>
          <div
            ref={contentRef}
            id={menuId}
            role="menu"
            aria-orientation="vertical"
            aria-label={ariaLabel}
            aria-labelledby={ariaLabel ? undefined : triggerProps.id}
            tabIndex={-1}
            data-state="open"
            style={style}
            onKeyDown={handleMenuKeyDown}
            className={clsx(
              'surface-raised z-[1000] flex min-w-[200px] max-w-xs flex-col rounded-card p-1 text-ink',
              'outline-none focus-visible:outline-none',
              className,
            )}
          >
            {children}
          </div>
        </FloatingPortal>
      ) : null}
    </MenuContext.Provider>
  );
}

export interface MenuItemProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onSelect'> {
  /** Called when the item is chosen (click, Enter or Space). */
  onSelect?: () => void;
  /** Red text, for destructive actions such as "Delete meeting…". */
  destructive?: boolean;
  /** Optional leading icon. Use sparingly: only when the icon helps recognition. */
  icon?: ReactNode;
  /** Keep the menu open after choosing this item. */
  keepOpen?: boolean;
}

export const MenuItem = forwardRef<HTMLButtonElement, MenuItemProps>(function MenuItem(
  { onSelect, destructive = false, icon, keepOpen = false, className, children, onClick, onPointerMove, onPointerLeave, ...props },
  ref,
) {
  const ctx = useContext(MenuContext);
  return (
    <button
      ref={ref}
      type="button"
      role="menuitem"
      tabIndex={-1}
      data-destructive={destructive || undefined}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (!keepOpen) ctx?.close(true);
        onSelect?.();
      }}
      onPointerMove={(event) => {
        onPointerMove?.(event);
        // The highlight follows the pointer, and keyboard navigation continues from there.
        if (!props.disabled && document.activeElement !== event.currentTarget) {
          event.currentTarget.focus({ preventScroll: true });
        }
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event);
        if (document.activeElement === event.currentTarget) ctx?.focusContent();
      }}
      className={clsx(
        'flex min-h-8 w-full select-none items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-body',
        'outline-none focus:bg-fill focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40',
        '[&_svg]:size-4 [&_svg]:shrink-0',
        destructive ? 'text-rec [&_svg]:text-rec' : 'text-ink [&_svg]:text-muted',
        className,
      )}
      {...props}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  );
});

export function MenuSeparator({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div role="separator" className={clsx('mx-2.5 my-1 h-px bg-border', className)} {...props} />;
}

export interface MoreMenuProps extends Omit<MenuProps, 'trigger'> {
  /** Accessible name and tooltip of the trigger. Default "More". */
  label?: string;
  size?: 'sm' | 'md';
  /** Extra classes for the trigger button. */
  triggerClassName?: string;
  disabled?: boolean;
}

/** A "···" icon button (aria-label "More") that opens a Menu. Aligned to the trigger's right edge. */
export function MoreMenu({ label = 'More', size = 'md', triggerClassName, disabled, align = 'end', ...props }: MoreMenuProps) {
  return (
    <Menu
      align={align}
      {...props}
      trigger={
        <IconButton label={label} size={size} className={triggerClassName} disabled={disabled}>
          <MoreHorizontal aria-hidden="true" />
        </IconButton>
      }
    />
  );
}

export default Menu;
