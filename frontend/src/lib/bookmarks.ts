/**
 * Moments marked during a recording. Times are seconds from the start of the recording with
 * pauses left out, the same clock as a transcript line's `timestamp`.
 */

/** The global shortcut that marks a moment while recording (see `bookmarks.rs`). */
export function bookmarkShortcutLabel(platform: string = typeof navigator === 'undefined' ? '' : navigator.platform): string {
  return platform.toLowerCase().includes('mac') ? '⇧⌘B' : 'Ctrl+Shift+B';
}

/**
 * The lines a mark belongs to: for each mark, the last line that started at or before it (the
 * first line when the mark comes earlier). `complete` is false while only part of a transcript
 * is loaded; marks after the last loaded line then wait for more lines.
 */
export function markedSegmentIds(
  segments: ReadonlyArray<{ id: string; timestamp: number }>,
  marks: ReadonlyArray<number>,
  complete = true,
): Set<string> {
  const ids = new Set<string>();
  if (segments.length === 0 || marks.length === 0) return ids;
  const last = segments[segments.length - 1];
  for (const mark of marks) {
    if (!complete && mark > last.timestamp) continue;
    let found = segments[0];
    for (const segment of segments) {
      if (segment.timestamp > mark) break;
      found = segment;
    }
    ids.add(found.id);
  }
  return ids;
}
