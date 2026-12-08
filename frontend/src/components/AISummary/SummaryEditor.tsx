// Plain markdown editor: a textarea with a small formatting toolbar. Loaded lazily on first Edit.
import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Bold, Heading2, Italic, List, ListChecks } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { Kbd } from '@/components/ui/kbd';

export interface SummaryEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Cmd/Ctrl+S inside the editor. */
  onRequestSave?: () => void;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
/** Shortcut text: "⌘B" on macOS, "Ctrl+B" elsewhere. */
const shortcut = (key: string) => (isMac ? `\u2318${key}` : `Ctrl+${key}`);

/**
 * Replace [start, end) with `text` through the browser's editing command so native undo keeps
 * working; fall back to a direct value change if the command is unavailable.
 */
function replaceRange(
  textarea: HTMLTextAreaElement,
  start: number,
  end: number,
  text: string,
  onChange: (value: string) => void,
  selection: [number, number],
) {
  textarea.focus();
  textarea.setSelectionRange(start, end);
  let inserted = false;
  try {
    inserted = typeof document.execCommand === 'function' && document.execCommand('insertText', false, text);
  } catch {
    inserted = false;
  }
  if (!inserted) {
    const value = textarea.value;
    onChange(value.slice(0, start) + text + value.slice(end));
  }
  requestAnimationFrame(() => textarea.setSelectionRange(selection[0], selection[1]));
}

export default function SummaryEditor({ value, onChange, onRequestSave }: SummaryEditorProps) {
  const ref = useRef<HTMLTextAreaElement>(null);

  const wrap = (marker: string, placeholder: string) => {
    const textarea = ref.current;
    if (!textarea) return;
    const { selectionStart: start, selectionEnd: end } = textarea;
    const selected = textarea.value.slice(start, end) || placeholder;
    const text = `${marker}${selected}${marker}`;
    replaceRange(textarea, start, end, text, onChange, [start + marker.length, start + marker.length + selected.length]);
  };

  /** Toggle a prefix on every line touched by the selection. */
  const prefixLines = (prefix: string) => {
    const textarea = ref.current;
    if (!textarea) return;
    const value = textarea.value;
    const lineStart = value.lastIndexOf('\n', textarea.selectionStart - 1) + 1;
    let lineEnd = value.indexOf('\n', textarea.selectionEnd);
    if (lineEnd === -1) lineEnd = value.length;
    const lines = value.slice(lineStart, lineEnd).split('\n');
    const allPrefixed = lines.every((line) => line.startsWith(prefix));
    const next = lines
      .map((line) => {
        if (allPrefixed) return line.slice(prefix.length);
        // Replace another list or heading marker instead of stacking markers.
        return prefix + line.replace(/^(#{1,6} |- \[[ xX]\] |[-*+] |\d+\. )/, '');
      })
      .join('\n');
    replaceRange(textarea, lineStart, lineEnd, next, onChange, [lineStart, lineStart + next.length]);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      onRequestSave?.();
    } else if (key === 'b') {
      event.preventDefault();
      wrap('**', 'bold text');
    } else if (key === 'i') {
      event.preventDefault();
      wrap('*', 'italic text');
    }
  };

  const tools: Array<{ label: string; icon: ReactNode; run: () => void }> = [
    { label: `Bold (${shortcut('B')})`, icon: <Bold />, run: () => wrap('**', 'bold text') },
    { label: `Italic (${shortcut('I')})`, icon: <Italic />, run: () => wrap('*', 'italic text') },
    { label: 'Heading', icon: <Heading2 />, run: () => prefixLines('## ') },
    { label: 'Bulleted list', icon: <List />, run: () => prefixLines('- ') },
    { label: 'Checklist', icon: <ListChecks />, run: () => prefixLines('- [ ] ') },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-card bg-fill focus-within:ring-1 focus-within:ring-ink/25">
      <div role="toolbar" aria-label="Formatting" className="flex items-center gap-0.5 px-1.5 pt-1.5">
        {tools.map((tool) => (
          <IconButton
            key={tool.label}
            label={tool.label}
            size="sm"
            className="text-muted hover:text-ink"
            // Keep the caret in the textarea.
            onMouseDown={(event) => event.preventDefault()}
            onClick={tool.run}
          >
            {tool.icon}
          </IconButton>
        ))}
        <span className="ml-auto hidden pr-2 text-small text-muted sm:inline">
          Markdown · <Kbd>{shortcut('S')}</Kbd> saves
        </span>
      </div>
      <textarea
        ref={ref}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label="Summary (Markdown)"
        spellCheck
        className="custom-scrollbar min-h-[16rem] flex-1 resize-none bg-transparent px-4 py-3 font-mono text-footnote leading-[22px] text-ink outline-none placeholder:text-muted focus-visible:outline-none"
        placeholder="Write the summary in Markdown."
      />
    </div>
  );
}
