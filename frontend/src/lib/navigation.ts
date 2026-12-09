// Tiny history (pathname) router for the single-page app.
//
// Native code navigates the webview by real path (the tray calls
// `window.location.assign('/settings')` and `window.location.assign('/')`), so
// routing is based on `location.pathname`, not on the hash.
//
// The hooks read `window.location` directly and need no provider, so components
// and providers work in tests that render them without a router.
import {
  createElement,
  forwardRef,
  useMemo,
  useSyncExternalStore,
  type AnchorHTMLAttributes,
  type MouseEvent,
} from 'react';

const NAVIGATE_EVENT = 'swaraloka:navigate';

export interface NavigateOptions {
  /** Replace the current history entry instead of pushing a new one. */
  replace?: boolean;
}

export interface AppRouter {
  push: (href: string) => void;
  replace: (href: string) => void;
  back: () => void;
}

function hasHistory(): boolean {
  return (
    typeof window !== 'undefined' &&
    !!window.location &&
    !!window.history &&
    typeof window.addEventListener === 'function'
  );
}

/** Navigate to an in-app path such as `/meeting-details?id=meeting-1`. */
export function navigate(to: string, options: NavigateOptions = {}): void {
  if (!hasHistory()) return;
  const url = new URL(to, window.location.href);
  if (url.origin !== window.location.origin) {
    window.location.assign(url.href);
    return;
  }
  const target = `${url.pathname}${url.search}${url.hash}`;
  if (options.replace) {
    window.history.replaceState(null, '', target);
  } else {
    window.history.pushState(null, '', target);
  }
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
}

/** Go back one entry; falls back to `/` when there is nothing to go back to. */
export function goBack(): void {
  if (!hasHistory()) return;
  if (window.history.length > 1) {
    window.history.back();
  } else {
    navigate('/', { replace: true });
  }
}

function subscribe(onChange: () => void): () => void {
  if (!hasHistory()) return () => {};
  window.addEventListener('popstate', onChange);
  window.addEventListener(NAVIGATE_EVENT, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(NAVIGATE_EVENT, onChange);
  };
}

function getPathname(): string {
  if (typeof window === 'undefined' || !window.location) return '/';
  return window.location.pathname || '/';
}

function getSearch(): string {
  if (typeof window === 'undefined' || !window.location) return '';
  return window.location.search || '';
}

const getServerPathname = () => '/';
const getServerSearch = () => '';

/** Current pathname, for example `/meeting-details`. */
export function usePathname(): string {
  return useSyncExternalStore(subscribe, getPathname, getServerPathname);
}

/** Current query string as URLSearchParams (a new object only when the query changes). */
export function useSearchParams(): URLSearchParams {
  const search = useSyncExternalStore(subscribe, getSearch, getServerSearch);
  return useMemo(() => new URLSearchParams(search), [search]);
}

const router: AppRouter = {
  push: (href) => navigate(href),
  replace: (href) => navigate(href, { replace: true }),
  back: goBack,
};

/** `{ push, replace, back }`, a stable object. */
export function useRouter(): AppRouter {
  return router;
}

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  href: string;
  replace?: boolean;
}

/** In-app link: a real `<a href>` that navigates without reloading the page. */
export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(
  { href, replace, onClick, target, ...rest },
  ref,
) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      (target && target !== '_self')
    ) {
      return;
    }
    event.preventDefault();
    navigate(href, { replace });
  };
  return createElement('a', { ...rest, ref, href, target, onClick: handleClick });
});

export default Link;
