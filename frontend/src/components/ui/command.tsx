import {
  createContext,
  forwardRef,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type KeyboardEvent,
} from 'react';
import { clsx } from 'clsx';
import { Search } from 'lucide-react';
import { composeRefs } from './slot';
import { textOf } from './select';

/* ------------------------------------------------------------------------------------------------
 * Filterable list (a small replacement for cmdk):
 *   <Command>
 *     <CommandInput placeholder="Search models" />
 *     <CommandList>
 *       <CommandEmpty>No matching models.</CommandEmpty>
 *       <CommandGroup heading="...">
 *         <CommandItem value="llama3" onSelect={(value) => ...}>llama3</CommandItem>
 *       </CommandGroup>
 *     </CommandList>
 *   </Command>
 * Typing filters items by a case-insensitive substring of `value` (or the item text).
 * Arrow keys move the highlight, Enter chooses it.
 * ----------------------------------------------------------------------------------------------*/

interface CommandContextValue {
  search: string;
  setSearch: (value: string) => void;
  visibleCount: number;
}

const CommandContext = createContext<CommandContextValue | null>(null);

function useCommandContext() {
  return useContext(CommandContext) ?? { search: '', setSearch: () => {}, visibleCount: 1 };
}

function visibleItems(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>('[data-command-item]:not([aria-disabled="true"])'));
}

function setActive(root: HTMLElement | null, index: number) {
  const items = visibleItems(root);
  items.forEach((item, i) => {
    if (i === index) {
      item.setAttribute('data-selected', 'true');
      item.setAttribute('aria-selected', 'true');
      item.scrollIntoView?.({ block: 'nearest' });
    } else {
      item.removeAttribute('data-selected');
      item.setAttribute('aria-selected', 'false');
    }
  });
}

export interface CommandProps extends HTMLAttributes<HTMLDivElement> {
  /** Accepted for compatibility (filtering is always on). */
  shouldFilter?: boolean;
}

export const Command = forwardRef<HTMLDivElement, CommandProps>(function Command(
  { className, children, onKeyDown, shouldFilter: _shouldFilter, ...props },
  ref,
) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(1);

  // After each render: count visible items and highlight the first one when the search changes.
  useLayoutEffect(() => {
    const count = visibleItems(rootRef.current).length;
    setVisibleCount((prev) => (prev === count ? prev : count));
  });
  useLayoutEffect(() => {
    setActive(rootRef.current, 0);
  }, [search]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    const items = visibleItems(rootRef.current);
    if (items.length === 0) return;
    const index = items.findIndex((item) => item.hasAttribute('data-selected'));
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive(rootRef.current, (index + 1) % items.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(rootRef.current, (index - 1 + items.length) % items.length);
    } else if (event.key === 'Enter' && index >= 0) {
      event.preventDefault();
      items[index].click();
    }
  };

  return (
    <CommandContext.Provider value={{ search, setSearch, visibleCount }}>
      <div
        ref={composeRefs(ref, rootRef)}
        data-command-root=""
        onKeyDown={handleKeyDown}
        className={clsx('flex h-full w-full flex-col overflow-hidden rounded-card bg-raised text-text', className)}
        {...props}
      >
        {children}
      </div>
    </CommandContext.Provider>
  );
});

export const CommandInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function CommandInput(
  { className, onChange, value, ...props },
  ref,
) {
  const ctx = useCommandContext();
  return (
    <div className="flex h-10 items-center gap-2 border-b border-border px-3">
      <Search aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
      <input
        ref={ref}
        role="combobox"
        aria-expanded="true"
        aria-autocomplete="list"
        autoComplete="off"
        value={value ?? ctx.search}
        onChange={(event) => {
          onChange?.(event);
          ctx.setSearch(event.target.value);
        }}
        className={clsx(
          'h-full w-full bg-transparent text-body text-ink outline-none focus-visible:outline-none placeholder:text-muted disabled:opacity-50',
          className,
        )}
        {...props}
      />
    </div>
  );
});

export const CommandList = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function CommandList(
  { className, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      role="listbox"
      className={clsx('max-h-[300px] overflow-y-auto overflow-x-hidden p-1 custom-scrollbar', className)}
      {...props}
    />
  );
});

export const CommandEmpty = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function CommandEmpty(
  { className, ...props },
  ref,
) {
  const { visibleCount } = useCommandContext();
  if (visibleCount > 0) return null;
  return <div ref={ref} role="presentation" className={clsx('py-6 text-center text-body text-muted', className)} {...props} />;
});

export interface CommandGroupProps extends HTMLAttributes<HTMLDivElement> {
  heading?: React.ReactNode;
}

export const CommandGroup = forwardRef<HTMLDivElement, CommandGroupProps>(function CommandGroup(
  { heading, className, children, ...props },
  ref,
) {
  return (
    <div ref={ref} role="group" className={clsx('overflow-hidden p-1 text-text', className)} {...props}>
      {heading ? <div className="px-2 py-1.5 text-small font-medium text-muted">{heading}</div> : null}
      {children}
    </div>
  );
});

export interface CommandItemProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  value?: string;
  disabled?: boolean;
  /** Extra words that should match the search. */
  keywords?: string[];
  onSelect?: (value: string) => void;
}

export const CommandItem = forwardRef<HTMLDivElement, CommandItemProps>(function CommandItem(
  { value, disabled, keywords, onSelect, className, children, onClick, ...props },
  ref,
) {
  const { search } = useCommandContext();
  const itemValue = value ?? textOf(children);
  const haystack = [itemValue, ...(keywords ?? [])].join(' ').toLowerCase();
  if (search && !haystack.includes(search.trim().toLowerCase())) return null;
  return (
    <div
      ref={ref}
      role="option"
      data-command-item=""
      aria-disabled={disabled || undefined}
      aria-selected="false"
      onClick={(event) => {
        if (disabled) return;
        onClick?.(event);
        onSelect?.(itemValue);
      }}
      onPointerMove={(event) => {
        const root = event.currentTarget.closest<HTMLElement>('[data-command-root]');
        setActive(root, visibleItems(root).indexOf(event.currentTarget));
      }}
      className={clsx(
        'relative flex min-h-8 cursor-default select-none items-center gap-2 rounded-[6px] px-2 py-1.5 text-body text-ink outline-none',
        'data-[selected=true]:bg-fill data-[selected=true]:text-ink aria-disabled:pointer-events-none aria-disabled:opacity-50',
        '[&_svg]:size-4 [&_svg]:shrink-0',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
});

export function CommandSeparator({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div role="separator" className={clsx('-mx-1 h-px bg-border', className)} {...props} />;
}

export function CommandShortcut({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={clsx('ml-auto text-small tabular-nums text-muted', className)} {...props} />;
}
