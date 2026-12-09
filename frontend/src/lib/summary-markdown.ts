// Pure converters between the stored summary formats and markdown.
//
// A summary row can hold one of three shapes (see uimap/editor.md §2):
//   A. { markdown, english_cache?, reasoning_stripped?, normalization_fallback? }  (generated)
//   B. { summary_json: BlockNote blocks, markdown? }                              (old UI edits)
//   C. { MeetingName?, _section_order?, [section]: { title?, blocks: [...] } }   (legacy import)
// The UI shows and edits markdown only, and saves format A.

import type { SummaryDataResponse } from '@/types';
import { REASONING_MARKER, isSummaryObject } from './summary-content';

export type SummaryMarkdownFormat = 'markdown' | 'blocknote' | 'legacy' | 'empty';

type Json = Record<string, unknown>;

const LEGACY_RESERVED_KEYS = new Set(['MeetingName', '_section_order', 'markdown', 'summary_json']);
/** Keys of the generated summary that survive a user edit. */
export const PRESERVED_SUMMARY_KEYS = ['english_cache', 'reasoning_stripped', 'normalization_fallback'] as const;

function hasOwn(object: Json, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

// ---------------------------------------------------------------------------------------------
// Joining blocks: list items sit on consecutive lines, everything else is separated by a blank line.

interface Chunk {
  text: string;
  list: boolean;
}

function joinChunks(chunks: Chunk[]): string {
  let out = '';
  chunks.forEach((chunk, index) => {
    if (index > 0) {
      out += chunks[index - 1].list && chunk.list ? '\n' : '\n\n';
    }
    out += chunk.text;
  });
  return out;
}

function indentLines(text: string, indent: string): string {
  if (!indent) return text;
  return text
    .split('\n')
    .map((line) => (line.length > 0 ? indent + line : line))
    .join('\n');
}

// ---------------------------------------------------------------------------------------------
// BlockNote inline content

function wrapStyled(text: string, marker: string): string {
  // Markdown emphasis does not work with whitespace just inside the markers.
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  if (!match || match[2].length === 0) return text;
  return `${match[1]}${marker}${match[2]}${marker}${match[3]}`;
}

function styledTextToMarkdown(node: Json): string {
  let text = str(node.text);
  if (!text) return '';
  const styles = isSummaryObject(node.styles) ? node.styles : {};
  if (styles.code === true) {
    const fence = text.includes('`') ? '``' : '`';
    const pad = fence.length > 1 ? ' ' : '';
    return `${fence}${pad}${text}${pad}${fence}`;
  }
  if (styles.strike === true) text = wrapStyled(text, '~~');
  if (styles.italic === true) text = wrapStyled(text, '*');
  if (styles.bold === true) text = wrapStyled(text, '**');
  // underline, textColor and backgroundColor have no markdown form.
  return text;
}

/** Converts BlockNote inline content (styled text and links) to markdown. */
export function inlineToMarkdown(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(inlineToMarkdown).join('');
  if (!isSummaryObject(content)) return '';

  if (content.type === 'link') {
    const label = inlineToMarkdown(content.content);
    const href = str(content.href);
    if (!href) return label;
    return `[${label || href}](${href})`;
  }
  if (typeof content.text === 'string') return styledTextToMarkdown(content);
  if (content.content !== undefined) return inlineToMarkdown(content.content);
  return '';
}

/** Inline content without any markdown styling (for code blocks). */
function inlineToPlainText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(inlineToPlainText).join('');
  if (!isSummaryObject(content)) return '';
  if (typeof content.text === 'string') return content.text;
  return inlineToPlainText(content.content);
}

function tableCellToMarkdown(cell: unknown): string {
  const content = Array.isArray(cell) ? cell : isSummaryObject(cell) ? cell.content : cell;
  return inlineToMarkdown(content)
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function tableToMarkdown(content: unknown): string {
  if (!isSummaryObject(content) || !Array.isArray(content.rows)) return '';
  const rows = content.rows
    .map((row) => (isSummaryObject(row) && Array.isArray(row.cells) ? row.cells.map(tableCellToMarkdown) : []))
    .filter((cells) => cells.length > 0);
  if (rows.length === 0) return '';

  const columns = Math.max(...rows.map((cells) => cells.length));
  const line = (cells: string[]) => {
    const padded = Array.from({ length: columns }, (_, i) => cells[i] ?? '');
    return `| ${padded.join(' | ')} |`;
  };
  const separator = `| ${Array.from({ length: columns }, () => '---').join(' | ')} |`;
  return [line(rows[0]), separator, ...rows.slice(1).map(line)].join('\n');
}

// ---------------------------------------------------------------------------------------------
// BlockNote blocks

function blockToChunk(block: Json, numberedIndex: number): Chunk | null {
  const props = isSummaryObject(block.props) ? block.props : {};
  const type = str(block.type) || 'paragraph';
  const inline = () => inlineToMarkdown(block.content).trim();

  switch (type) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(props.level) || 1));
      const text = inline();
      return text ? { text: `${'#'.repeat(level)} ${text.replace(/\r?\n/g, ' ')}`, list: false } : null;
    }
    case 'quote': {
      const text = inline();
      return text ? { text: text.split(/\r?\n/).map((l) => `> ${l}`).join('\n'), list: false } : null;
    }
    case 'codeBlock': {
      const code = inlineToPlainText(block.content);
      const language = str(props.language);
      const fence = code.includes('```') ? '````' : '```';
      return { text: `${fence}${language}\n${code}\n${fence}`, list: false };
    }
    case 'bulletListItem':
    case 'toggleListItem':
    case 'numberedListItem':
    case 'checkListItem': {
      const marker =
        type === 'numberedListItem'
          ? `${numberedIndex}. `
          : type === 'checkListItem'
            ? props.checked === true ? '- [x] ' : '- [ ] '
            : '- ';
      const continuation = ' '.repeat(type === 'checkListItem' ? 2 : marker.length);
      const text = inline().replace(/\r?\n/g, `\n${continuation}`);
      return { text: `${marker}${text}`, list: true };
    }
    case 'table': {
      const text = tableToMarkdown(block.content);
      return text ? { text, list: false } : null;
    }
    case 'image': {
      const url = str(props.url);
      if (!url) return null;
      const alt = (str(props.caption) || str(props.name)).replace(/[[\]]/g, '');
      return { text: `![${alt}](${url})`, list: false };
    }
    case 'file':
    case 'video':
    case 'audio': {
      const url = str(props.url);
      if (!url) return null;
      const label = (str(props.name) || str(props.caption) || url).replace(/[[\]]/g, '');
      return { text: `[${label}](${url})`, list: false };
    }
    default: {
      // paragraph and unknown block types: inline text when present.
      const text = inline();
      return text ? { text, list: false } : null;
    }
  }
}

function listChildIndent(block: Json, chunk: Chunk): string {
  if (!chunk.list) return '';
  if (block.type === 'checkListItem') return '  ';
  const marker = /^(\d+\. |- )/.exec(chunk.text);
  return ' '.repeat(marker ? marker[1].length : 2);
}

function blocksToChunks(blocks: unknown[]): Chunk[] {
  const chunks: Chunk[] = [];
  let numbered = 0;
  let previousType = '';

  for (const raw of blocks) {
    if (!isSummaryObject(raw)) continue;
    const type = str(raw.type);
    if (type === 'numberedListItem') {
      const props = isSummaryObject(raw.props) ? raw.props : {};
      const start = Number(props.start);
      numbered = previousType === 'numberedListItem' ? numbered + 1 : Number.isFinite(start) && start > 0 ? start : 1;
    }
    previousType = type;

    const chunk = blockToChunk(raw, numbered);
    const children = Array.isArray(raw.children) ? blocksToChunks(raw.children) : [];

    if (chunk) {
      if (children.length > 0) {
        const indent = listChildIndent(raw, chunk);
        const nested = indentLines(joinChunks(children), indent);
        // A nested list directly under a list item needs no blank line.
        const separator = chunk.list && children[0].list ? '\n' : '\n\n';
        chunks.push({ text: `${chunk.text}${separator}${nested}`, list: chunk.list && children[children.length - 1].list });
      } else {
        chunks.push(chunk);
      }
    } else if (children.length > 0) {
      chunks.push(...children);
    }
  }
  return chunks;
}

/**
 * Converts BlockNote JSON blocks (format B `summary_json`) to GFM markdown.
 * `depth` indents the output by two spaces per level.
 */
export function blockNoteToMarkdown(blocks: unknown, depth = 0): string {
  if (!Array.isArray(blocks)) return '';
  return indentLines(joinChunks(blocksToChunks(blocks)), '  '.repeat(Math.max(0, depth)));
}

// ---------------------------------------------------------------------------------------------
// Legacy sections

function isLegacySection(value: unknown): value is Json & { blocks: unknown[] } {
  return isSummaryObject(value) && Array.isArray(value.blocks);
}

function legacySectionKeys(data: Json): string[] {
  const candidates = Object.keys(data).filter(
    (key) => !LEGACY_RESERVED_KEYS.has(key) && isLegacySection(data[key]),
  );
  const order = data._section_order;
  if (!Array.isArray(order) || !order.every((key) => typeof key === 'string')) {
    return candidates;
  }
  const ordered = (order as string[]).filter((key, index) => candidates.includes(key) && order.indexOf(key) === index);
  // Sections missing from _section_order still go at the end so nothing is lost on save.
  return [...ordered, ...candidates.filter((key) => !ordered.includes(key))];
}

/** Converts legacy Meetily section objects (format C) to markdown, one `##` heading per section. */
export function legacySectionsToMarkdown(data: unknown): string {
  if (!isSummaryObject(data)) return '';
  const sections: string[] = [];

  for (const key of legacySectionKeys(data)) {
    const section = data[key] as Json & { blocks: unknown[] };
    const chunks: Chunk[] = [];
    for (const block of section.blocks) {
      if (!isSummaryObject(block)) continue;
      const content = str(block.content).trim();
      if (!content) continue;
      switch (block.type) {
        case 'heading1':
          chunks.push({ text: `### ${content.replace(/\r?\n/g, ' ')}`, list: false });
          break;
        case 'heading2':
          chunks.push({ text: `#### ${content.replace(/\r?\n/g, ' ')}`, list: false });
          break;
        case 'bullet':
          chunks.push({ text: `- ${content.replace(/\r?\n/g, '\n  ')}`, list: true });
          break;
        default:
          chunks.push({ text: content, list: false });
      }
    }
    if (chunks.length === 0) continue;
    const title = (str(section.title).trim() || key).replace(/\r?\n/g, ' ');
    sections.push(`## ${title}\n\n${joinChunks(chunks)}`);
  }
  return sections.join('\n\n');
}

// ---------------------------------------------------------------------------------------------
// Entry points

/** Which stored format the UI reads markdown from. Matches the validator order: markdown first. */
export function detectSummaryFormat(data: unknown): SummaryMarkdownFormat {
  if (!isSummaryObject(data)) return 'empty';
  if (typeof data.markdown === 'string' && data.markdown.trim().length > 0) return 'markdown';
  if (Array.isArray(data.summary_json) && blockNoteToMarkdown(data.summary_json).trim()) return 'blocknote';
  if (legacySectionsToMarkdown(data).trim()) return 'legacy';
  return 'empty';
}

/** The single source of markdown for display, editing, copying and saving. */
export function summaryToMarkdown(data: unknown): string {
  switch (detectSummaryFormat(data)) {
    case 'markdown':
      return (data as Json).markdown as string;
    case 'blocknote':
      return blockNoteToMarkdown((data as Json).summary_json);
    case 'legacy':
      return legacySectionsToMarkdown(data);
    default:
      return '';
  }
}

const THINK_ENVELOPE = /<think(?:ing)?(?:\s+[^>]*)?>[\s\S]*?<\/think(?:ing)?\s*>/gi;
const FENCE_PREFIXES = ['```markdown\n', '```\n', '```markdown\r\n', '```\r\n'];

/** Mirrors Rust `clean_llm_markdown_detailed`: drops <think> envelopes, trims and unwraps one outer fence. */
export function cleanSummaryMarkdown(raw: string): string {
  const trimmed = raw.replace(THINK_ENVELOPE, '').trim();
  for (const prefix of FENCE_PREFIXES) {
    if (trimmed.startsWith(prefix) && trimmed.endsWith('```') && trimmed.length >= prefix.length + 3) {
      return trimmed.slice(prefix.length, trimmed.length - 3).trim();
    }
  }
  return trimmed;
}

export type SummaryMarkdownValidation =
  | { ok: true }
  | { ok: false; reason: 'reasoning' | 'empty'; message: string };

/**
 * Mirrors the checks Rust runs before it stores a summary (`summary_is_renderable`), so the user
 * gets a specific message instead of the generic backend error.
 */
export function validateSummaryMarkdown(markdown: string): SummaryMarkdownValidation {
  if (REASONING_MARKER.test(markdown)) {
    return {
      ok: false,
      reason: 'reasoning',
      message: "Remove the <think> or <thinking> tags before saving. Summaries can't contain model reasoning markers.",
    };
  }
  if (cleanSummaryMarkdown(markdown).length === 0) {
    return { ok: false, reason: 'empty', message: 'The summary is empty. Add some text before saving.' };
  }
  return { ok: true };
}

/**
 * The object sent to `api_save_meeting_summary` after an edit: the markdown plus the generated
 * metadata worth keeping. BlockNote JSON and legacy sections are not carried over, because they
 * would be stale next to the edited markdown.
 */
export function buildSummarySavePayload(original: unknown, markdown: string): SummaryDataResponse {
  const payload: SummaryDataResponse = { markdown };
  if (isSummaryObject(original)) {
    for (const key of PRESERVED_SUMMARY_KEYS) {
      if (hasOwn(original, key) && original[key] !== undefined) {
        payload[key] = original[key];
      }
    }
  }
  return payload;
}
