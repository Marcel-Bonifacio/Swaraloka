/** A run of text, marked when it matches a search word. */
export interface HighlightPart {
  text: string;
  hit: boolean;
}

/**
 * Splits `text` into runs, marking each place a word of `query` appears
 * (ignoring case). Longer words win where words overlap.
 */
export function highlightParts(text: string, query: string): HighlightPart[] {
  if (!text) return [];
  const words = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  if (words.length === 0) return [{ text, hit: false }];

  const escaped = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(escaped.join('|'), 'giu');
  const parts: HighlightPart[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > last) parts.push({ text: text.slice(last, start), hit: false });
    parts.push({ text: match[0], hit: true });
    last = start + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), hit: false });
  return parts;
}
