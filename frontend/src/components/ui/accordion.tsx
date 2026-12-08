import {
  createContext,
  forwardRef,
  useContext,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
} from 'react';
import { clsx } from 'clsx';
import { ChevronDown } from 'lucide-react';

/* Disclosure sections. type="single" (optionally collapsible) or type="multiple". */

interface AccordionContextValue {
  isOpen: (value: string) => boolean;
  toggle: (value: string) => void;
}

const AccordionContext = createContext<AccordionContextValue | null>(null);
const ItemContext = createContext<{ value: string; open: boolean; id: string } | null>(null);

type SingleProps = {
  type?: 'single';
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  collapsible?: boolean;
};
type MultipleProps = {
  type: 'multiple';
  value?: string[];
  defaultValue?: string[];
  onValueChange?: (value: string[]) => void;
  collapsible?: never;
};

export type AccordionProps = Omit<HTMLAttributes<HTMLDivElement>, 'defaultValue' | 'onChange'> &
  (SingleProps | MultipleProps);

export const Accordion = forwardRef<HTMLDivElement, AccordionProps>(function Accordion(props, ref) {
  const { type = 'single', value, defaultValue, onValueChange, collapsible, className, ...rest } = props as Omit<
    AccordionProps,
    'type' | 'value' | 'defaultValue' | 'onValueChange' | 'collapsible'
  > & {
    type?: 'single' | 'multiple';
    value?: string | string[];
    defaultValue?: string | string[];
    onValueChange?: ((value: string) => void) | ((value: string[]) => void);
    collapsible?: boolean;
  };
  const toArray = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : v ? [v] : []);
  const [internal, setInternal] = useState<string[]>(toArray(defaultValue));
  const open = value !== undefined ? toArray(value) : internal;

  const toggle = (item: string) => {
    let next: string[];
    if (type === 'multiple') {
      next = open.includes(item) ? open.filter((v) => v !== item) : [...open, item];
    } else if (open.includes(item)) {
      if (!collapsible) return;
      next = [];
    } else {
      next = [item];
    }
    if (value === undefined) setInternal(next);
    if (type === 'multiple') (onValueChange as ((v: string[]) => void) | undefined)?.(next);
    else (onValueChange as ((v: string) => void) | undefined)?.(next[0] ?? '');
  };

  return (
    <AccordionContext.Provider value={{ isOpen: (v) => open.includes(v), toggle }}>
      <div ref={ref} className={className} {...rest} />
    </AccordionContext.Provider>
  );
});

export interface AccordionItemProps extends HTMLAttributes<HTMLDivElement> {
  value: string;
  disabled?: boolean;
}

export const AccordionItem = forwardRef<HTMLDivElement, AccordionItemProps>(function AccordionItem(
  { value, className, ...props },
  ref,
) {
  const ctx = useContext(AccordionContext);
  const open = !!ctx?.isOpen(value);
  const id = useId();
  return (
    <ItemContext.Provider value={{ value, open, id }}>
      <div
        ref={ref}
        data-state={open ? 'open' : 'closed'}
        className={clsx('border-b border-border last:border-b-0', className)}
        {...props}
      />
    </ItemContext.Provider>
  );
});

export const AccordionTrigger = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(
  function AccordionTrigger({ className, children, onClick, ...props }, ref) {
    const ctx = useContext(AccordionContext);
    const item = useContext(ItemContext);
    const open = !!item?.open;
    return (
      <h3 className="flex">
        <button
          ref={ref}
          type="button"
          id={item ? `${item.id}-trigger` : undefined}
          aria-expanded={open}
          aria-controls={item ? `${item.id}-content` : undefined}
          data-state={open ? 'open' : 'closed'}
          onClick={(event) => {
            onClick?.(event);
            if (!event.defaultPrevented && item) ctx?.toggle(item.value);
          }}
          className={clsx(
            'flex min-h-11 flex-1 items-center justify-between gap-4 rounded-control py-3 text-left text-body font-medium text-ink',
            'transition-colors duration-150 ease-out hover:text-muted',
            'disabled:pointer-events-none disabled:opacity-50',
            className,
          )}
          {...props}
        >
          {children}
          <ChevronDown
            aria-hidden="true"
            className={clsx('size-4 shrink-0 text-muted transition-transform duration-150 ease-out', open && 'rotate-180')}
          />
        </button>
      </h3>
    );
  },
);

export const AccordionContent = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function AccordionContent(
  { className, children, ...props },
  ref,
) {
  const item = useContext(ItemContext);
  if (!item?.open) return null;
  return (
    <div
      ref={ref}
      role="region"
      id={`${item.id}-content`}
      aria-labelledby={`${item.id}-trigger`}
      data-state="open"
      className="overflow-hidden text-body"
      {...props}
    >
      <div className={clsx('pb-4 pt-0', className)}>{children}</div>
    </div>
  );
});
