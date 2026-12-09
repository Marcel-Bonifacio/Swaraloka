// Markdown renderer for summaries. Loaded lazily (react-markdown + remark-gfm are its own chunk).
//
// Safety: raw HTML in the markdown is not rendered (no rehype-raw), so it shows as text. Links do
// not navigate the app window: a click opens https links in the system browser (the native
// open_external_url command accepts https only). Plain http links show as text with the address
// visible. Images are never loaded (that would contact a server the user did not choose); they show
// as a link instead.
import { memo, type MouseEvent, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { clsx } from 'clsx';

// Typography plugin colours mapped onto the theme tokens, so light and dark both follow the OS.
// Reading size 15/24; links in --ink with an underline; no tinted fills except code.
export const PROSE_CLASSES = [
  'prose prose-sm max-w-none text-[15px] leading-6',
  '[--tw-prose-body:rgb(var(--text))]',
  '[--tw-prose-headings:rgb(var(--ink))]',
  '[--tw-prose-lead:rgb(var(--text))]',
  '[--tw-prose-bold:rgb(var(--ink))]',
  '[--tw-prose-links:rgb(var(--ink))]',
  '[--tw-prose-counters:rgb(var(--muted))]',
  '[--tw-prose-bullets:rgb(var(--muted))]',
  '[--tw-prose-hr:rgb(var(--border))]',
  '[--tw-prose-quotes:rgb(var(--ink))]',
  '[--tw-prose-quote-borders:rgb(var(--border))]',
  '[--tw-prose-captions:rgb(var(--muted))]',
  '[--tw-prose-code:rgb(var(--ink))]',
  '[--tw-prose-pre-code:rgb(var(--ink))]',
  '[--tw-prose-pre-bg:rgb(var(--subtle))]',
  '[--tw-prose-th-borders:rgb(var(--border))]',
  '[--tw-prose-td-borders:rgb(var(--border))]',
  'prose-headings:font-semibold prose-headings:tracking-[-0.01em]',
  'prose-h1:text-heading prose-h1:mb-3 prose-h2:text-headline prose-h2:mb-2 prose-h2:mt-8 prose-h3:text-title prose-h3:mt-6 prose-h3:mb-1.5',
  'prose-p:my-3 prose-ul:my-3 prose-ol:my-3 prose-li:my-1 prose-hr:my-8',
  'prose-a:font-normal prose-a:underline prose-a:decoration-[rgb(var(--ink)/0.35)] prose-a:underline-offset-2 prose-a:hover:decoration-[rgb(var(--ink))]',
  'prose-code:before:content-none prose-code:after:content-none',
  'prose-code:rounded prose-code:bg-fill prose-code:px-1 prose-code:py-0.5 prose-code:text-[0.9em] prose-code:font-normal',
  'prose-pre:rounded-card',
  'prose-table:my-4 prose-th:px-3 prose-th:py-2 prose-th:text-left prose-th:font-semibold prose-td:px-3 prose-td:py-2',
  'prose-blockquote:font-normal prose-blockquote:not-italic prose-blockquote:text-muted',
  '[&_blockquote_p]:before:content-none [&_blockquote_p]:after:content-none',
  // GFM task lists: the checkbox replaces the bullet.
  '[&_ul.contains-task-list]:list-none [&_ul.contains-task-list]:pl-1 [&_li.task-list-item]:pl-0',
  // No extra space above the first block.
  '[&>:first-child]:mt-0',
].join(' ');

function protocolOf(href: string | undefined): string | null {
  if (!href) return null;
  try {
    return new URL(href).protocol;
  } catch {
    return null;
  }
}

/** Only https links can be opened: the native command rejects every other scheme. */
function isOpenableUrl(href: string | undefined): href is string {
  return protocolOf(href) === 'https:';
}

function isWebUrl(href: string | undefined): href is string {
  const protocol = protocolOf(href);
  return protocol === 'https:' || protocol === 'http:';
}

/** Plain text of simple link children (enough to tell whether the address is already shown). */
function textOf(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(textOf).join('');
  return '';
}

async function openExternal(href: string) {
  try {
    await invoke('open_external_url', { url: href });
  } catch (error) {
    console.error('Failed to open link from summary:', error);
    toast.error("Couldn't open the link. Check your default browser.");
  }
}

function ExternalLink({ href, children }: { href?: string; children: ReactNode }) {
  if (!isOpenableUrl(href)) {
    if (isWebUrl(href)) {
      // http links cannot be opened from the app; keep the address visible so it can be copied.
      return (
        <span title="Only https links can be opened from Swaraloka">
          {children}
          {textOf(children).trim() !== href && <span className="text-muted"> ({href})</span>}
        </span>
      );
    }
    // Anchors (#), mailto: and relative links have nowhere sensible to go inside the app.
    return <span className="text-ink">{children}</span>;
  }
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void openExternal(href);
  };
  return (
    <a href={href} onClick={onClick} title={`Open ${href} in your browser`} rel="noreferrer noopener">
      {children}
    </a>
  );
}

const components: Components = {
  a: ({ href, children }) => <ExternalLink href={href}>{children}</ExternalLink>,
  img: ({ src, alt }) => {
    const label = alt ? `Image: ${alt}` : 'Image';
    const source = typeof src === 'string' ? src : undefined;
    return isWebUrl(source) ? (
      <ExternalLink href={source}>{label}</ExternalLink>
    ) : (
      <span className="text-muted">[{label}]</span>
    );
  },
  table: ({ children }) => (
    <div className="custom-scrollbar my-4 overflow-x-auto">
      <table className="my-0 w-full">{children}</table>
    </div>
  ),
  input: ({ type, checked }) =>
    type === 'checkbox' ? (
      <input type="checkbox" checked={!!checked} readOnly disabled className="mr-1.5 translate-y-px accent-[rgb(var(--ink))]" />
    ) : null,
};

const remarkPlugins = [remarkGfm];

export interface MarkdownContentProps {
  markdown: string;
  className?: string;
}

function MarkdownContent({ markdown, className }: MarkdownContentProps) {
  return (
    <div className={clsx(PROSE_CLASSES, className)}>
      <Markdown remarkPlugins={remarkPlugins} components={components}>
        {markdown}
      </Markdown>
    </div>
  );
}

export default memo(MarkdownContent);
