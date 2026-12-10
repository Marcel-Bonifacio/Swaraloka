// Tidies a transcript before it's summarised. Small summary models lose the thread in
// hesitations, one person's thought cut into many short lines, and lines that speech
// recognition wrote twice, so these are removed first. The saved transcript is unchanged.

import { transcriptLine } from './speakers';

export interface SummaryTranscriptLine {
  /** "[01:23]", or whatever the line shows as its time. */
  time: string;
  text: string;
  speaker?: string;
}

/** Hesitations that are never words: uh, uhm, umm, erm, hm, hmm. */
const ALWAYS_FILLER = String.raw`u+h+m*|um{2,}|erm+|h+m+`;
/**
 * Hesitations that are also words in some languages ("um" in German), so they're only taken
 * out where a comma or an ellipsis marks them as a pause: "Okay, um, let's start".
 */
const PAUSE_FILLER = String.raw`um|ah|eh`;
const FILLER = new RegExp(
  String.raw`(,?)\s*(?<![\p{L}\p{N}'’-])(?:(?:${ALWAYS_FILLER})(?![\p{L}\p{N}'’-])(?:,|\.\.\.|…)?|(?:${PAUSE_FILLER})(?:,|\.\.\.|…))`,
  'giu',
);

/** A merged line is closed at about this length, so long turns keep some timestamps. */
const MAX_MERGED_CHARS = 600;

/** `text` without hesitations, repeated sentences or stray punctuation. */
export function tidyLine(text: string): string {
  let out = text.replace(FILLER, '$1');
  // Sentences said twice in a row ("Thank you. Thank you.") are kept once.
  const sentences = out.split(/(?<=[.!?…])\s+/);
  out = sentences
    .filter((sentence, i) => i === 0 || normalise(sentence) !== normalise(sentences[i - 1]))
    .join(' ');
  // A line that is nothing but a hesitation ("Um.") goes too.
  if (new RegExp(String.raw`^(?:${PAUSE_FILLER})$`, 'i').test(normalise(out))) return '';
  out = out
    .replace(/\s+([,.!?…])/g, '$1')
    .replace(/,(?=[,.!?…])/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,.…]+/, '')
    .replace(/[\s,]+$/, '')
    .trim();
  // "Um, it turned out" becomes "It turned out", not "it turned out".
  return /^\p{Lu}/u.test(text.trim()) ? out.charAt(0).toUpperCase() + out.slice(1) : out;
}

function normalise(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** The transcript as summaries see it: one line per turn, tidied, with repeats dropped. */
export function summaryTranscriptText(lines: SummaryTranscriptLine[]): string {
  const out: SummaryTranscriptLine[] = [];
  let previous = '';
  for (const line of lines) {
    const text = tidyLine(line.text);
    const key = normalise(text);
    if (!key || key === previous) continue;
    previous = key;

    const speaker = line.speaker?.trim() || undefined;
    const last = out[out.length - 1];
    if (last && speaker && last.speaker === speaker && last.text.length + text.length < MAX_MERGED_CHARS) {
      last.text = `${last.text} ${text}`;
    } else {
      out.push({ time: line.time, text, speaker });
    }
  }
  return out.map((line) => transcriptLine(line.time, line.text, line.speaker)).join('\n');
}
