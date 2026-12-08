import {
  createContext,
  forwardRef,
  useContext,
  useId,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type KeyboardEvent,
} from 'react';
import { clsx } from 'clsx';

/*
 * Underline tabs (for example Summary / Transcript in the meeting view). Controlled.
 *
 *   <Tabs value={tab} onChange={setTab}>
 *     <TabList aria-label="Meeting">
 *       <Tab value="summary">Summary</Tab>
 *       <Tab value="transcript">Transcript</Tab>
 *     </TabList>
 *     <TabPanel value="summary">...</TabPanel>
 *     <TabPanel value="transcript">...</TabPanel>
 *   </Tabs>
 *
 * A row of 14px medium text tabs on a hairline. Active: --ink with a 2px --ink underline;
 * inactive: --muted, hover --ink. role tablist/tab/tabpanel; arrow keys (and Home/End) move
 * between tabs and select them. Only the active panel is rendered unless `keepMounted` is set.
 */

interface TabsContextValue {
  value: string;
  onChange: (value: string) => void;
  baseId: string;
}

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabsContext(component: string): TabsContextValue {
  const ctx = useContext(TabsContext);
  if (!ctx) throw new Error(`<${component}> must be used inside <Tabs>`);
  return ctx;
}

const safe = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '_');
const tabId = (baseId: string, value: string) => `${baseId}-tab-${safe(value)}`;
const panelId = (baseId: string, value: string) => `${baseId}-panel-${safe(value)}`;

export interface TabsProps<T extends string = string> extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  value: T;
  onChange: (value: T) => void;
}

export function Tabs<T extends string = string>({ value, onChange, className, children, ...props }: TabsProps<T>) {
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  return (
    <TabsContext.Provider value={{ value, onChange: onChange as (value: string) => void, baseId }}>
      <div className={className} {...props}>
        {children}
      </div>
    </TabsContext.Provider>
  );
}

export const TabList = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function TabList(
  { className, onKeyDown, ...props },
  ref,
) {
  const ctx = useTabsContext('TabList');

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    const tabs = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])'),
    );
    if (tabs.length === 0) return;
    const current = tabs.findIndex((tab) => tab === document.activeElement);
    const from = current >= 0 ? current : 0;
    let next: number;
    if (event.key === 'ArrowRight') next = (from + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (from - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return;
    event.preventDefault();
    const target = tabs[next];
    target.focus();
    const nextValue = target.dataset.value;
    if (nextValue !== undefined && nextValue !== ctx.value) ctx.onChange(nextValue);
  };

  return (
    <div
      ref={ref}
      role="tablist"
      aria-orientation="horizontal"
      onKeyDown={handleKeyDown}
      className={clsx('flex items-end gap-6 border-b border-border', className)}
      {...props}
    />
  );
});

export interface TabProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'value'> {
  value: string;
}

export const Tab = forwardRef<HTMLButtonElement, TabProps>(function Tab(
  { value, className, onClick, children, ...props },
  ref,
) {
  const ctx = useTabsContext('Tab');
  const selected = ctx.value === value;
  return (
    <button
      ref={ref}
      type="button"
      role="tab"
      id={tabId(ctx.baseId, value)}
      aria-selected={selected}
      aria-controls={panelId(ctx.baseId, value)}
      tabIndex={selected ? 0 : -1}
      data-value={value}
      data-state={selected ? 'active' : 'inactive'}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && !selected) ctx.onChange(value);
      }}
      className={clsx(
        // -mb-px puts the 2px underline on top of the list's hairline.
        'relative -mb-px inline-flex h-10 items-center gap-1.5 whitespace-nowrap border-b-2 text-body font-medium',
        'transition-colors duration-150 ease-out disabled:cursor-not-allowed disabled:opacity-40',
        selected ? 'border-ink text-ink' : 'border-transparent text-muted hover:text-ink',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
});

export interface TabPanelProps extends HTMLAttributes<HTMLDivElement> {
  value: string;
  /** Keep the panel in the DOM (hidden) while another tab is active, to preserve its state. */
  keepMounted?: boolean;
}

export const TabPanel = forwardRef<HTMLDivElement, TabPanelProps>(function TabPanel(
  { value, keepMounted = false, className, children, ...props },
  ref,
) {
  const ctx = useTabsContext('TabPanel');
  const selected = ctx.value === value;
  if (!selected && !keepMounted) return null;
  return (
    <div
      ref={ref}
      role="tabpanel"
      id={panelId(ctx.baseId, value)}
      aria-labelledby={tabId(ctx.baseId, value)}
      hidden={!selected}
      className={className}
      {...props}
    >
      {children}
    </div>
  );
});

export default Tabs;
