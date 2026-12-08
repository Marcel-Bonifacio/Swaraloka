import { useLayoutEffect, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Toaster as SonnerToaster, type ToasterProps } from 'sonner';
import { subscribeModals, topModal } from './top-layer';

/** Sonner variables mapped onto the Swaraloka tokens (follows light/dark automatically). */
const TOKEN_STYLE = {
  '--normal-bg': 'rgb(var(--raised))',
  '--normal-bg-hover': 'rgb(var(--subtle))',
  // The same hairline as menus and popovers (.surface-raised).
  '--normal-border': 'var(--raised-border)',
  '--normal-border-hover': 'var(--raised-border)',
  '--normal-text': 'rgb(var(--ink))',
  '--border-radius': 'var(--radius-card)',
} as CSSProperties;

/** No icons, except the red mark sonner shows for errors (and the loading spinner). */
const ICONS: ToasterProps['icons'] = {
  success: null,
  info: null,
  warning: null,
};

/**
 * App-wide toast outlet (sonner), bottom-right, on the --raised surface. Use `toast` from 'sonner'.
 * Keep toasts to one plain line; skip them when the screen already shows the result.
 *
 * Dialogs use showModal(), which makes everything outside the open dialog inert. So the outlet
 * renders into one host element that moves into the topmost open dialog (and back to <body> when
 * none is open). Moving the host keeps the same sonner instance, so visible toasts stay.
 */
export function Toaster(props: ToasterProps) {
  const [host] = useState(() => {
    const element = document.createElement('div');
    element.setAttribute('data-toaster-host', '');
    return element;
  });

  useLayoutEffect(() => {
    const place = () => {
      const target = topModal() ?? document.body;
      if (host.parentNode !== target) target.appendChild(host);
    };
    place();
    const unsubscribe = subscribeModals(place);
    return () => {
      unsubscribe();
      host.remove();
    };
  }, [host]);

  return createPortal(
    <SonnerToaster
      position="bottom-right"
      theme="system"
      style={TOKEN_STYLE}
      icons={ICONS}
      toastOptions={{
        classNames: {
          // --raised surface, 14px text; light mode has a soft shadow, dark only the hairline.
          toast: '!font-sans !text-body !shadow-pop !px-4 !py-3',
          title: '!font-medium !text-ink',
          description: '!text-muted',
          actionButton: '!h-7 !rounded-full !bg-brand !px-3 !text-small !font-medium !text-on-brand',
          cancelButton: '!h-7 !rounded-full !bg-fill !px-3 !text-small !font-medium !text-ink',
          error: '[&_[data-icon]]:!text-rec',
        },
      }}
      {...props}
    />,
    host,
  );
}

export { toast } from 'sonner';
export default Toaster;
