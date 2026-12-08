import type { MeetingSummary } from '@/types';

/** Same pattern as Rust `THINK_MARKER_REGEX` (src-tauri/src/summary/processor.rs). */
export const REASONING_MARKER = /<\/?think(?:ing)?(?:\s+[^>]*)?>/i;

type SummaryObject = Record<string, unknown>;

/** A plain JSON-like object: not null, not an array, not a Date/Map/Set/Promise. */
export function isSummaryObject(value: unknown): value is SummaryObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  return !(
    value instanceof Date
    || value instanceof Map
    || value instanceof Set
    || value instanceof Promise
  );
}

function hasOwn(object: SummaryObject, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function containsReasoningMarker(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(containsReasoningMarker);
  }
  if (!isSummaryObject(value)) {
    return false;
  }

  return Object.entries(value).some(([key, child]) => {
    if (typeof child === 'string') {
      return ['markdown', 'text', 'content'].includes(key) && REASONING_MARKER.test(child);
    }
    return ['summary_json', 'children', 'content', 'blocks'].includes(key)
      && containsReasoningMarker(child);
  });
}

function hasBlockText(value: unknown): boolean {
  if (typeof value === 'string') {
    return value.trim().length > 0;
  }
  if (Array.isArray(value)) {
    return value.some(hasBlockText);
  }
  return isSummaryObject(value)
    ? [value.text, value.content, value.children].some(hasBlockText)
    : false;
}

function hasLegacySectionText(value: unknown): boolean {
  if (!isSummaryObject(value) || !Array.isArray(value.blocks)) {
    return false;
  }
  return value.blocks.some((block) => (
    isSummaryObject(block)
    && typeof block.content === 'string'
    && block.content.trim().length > 0
  ));
}

export function hasVisibleSummaryContent(value: unknown): value is MeetingSummary {
  if (!isSummaryObject(value) || containsReasoningMarker(value)) {
    return false;
  }
  if (hasOwn(value, 'markdown')) {
    return typeof value.markdown === 'string' && value.markdown.trim().length > 0;
  }
  if (hasOwn(value, 'summary_json')) {
    return hasBlockText(value.summary_json);
  }
  return Object.entries(value)
    .filter(([key]) => key !== 'MeetingName' && key !== '_section_order')
    .some(([, section]) => hasLegacySectionText(section));
}

function isOptional(value: unknown, type: 'string' | 'boolean'): boolean {
  return value === undefined || typeof value === type;
}

export function readSummaryMetadata(value: unknown) {
  const valid = isSummaryObject(value)
    && isOptional(value.MeetingName, 'string')
    && isOptional(value.reasoning_stripped, 'boolean')
    && isOptional(value.normalization_fallback, 'boolean');

  return valid
    ? {
        meetingName: (value.MeetingName as string | undefined) ?? null,
        reasoningStripped: value.reasoning_stripped === true,
        normalizationFallback: value.normalization_fallback === true,
      }
    : {
        meetingName: null,
        reasoningStripped: false,
        normalizationFallback: false,
      };
}

export function parseSummaryContent(value: unknown): MeetingSummary | null {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return hasVisibleSummaryContent(value) ? value : null;
}

/**
 * The meeting view's first tab: the one picked last in this session, otherwise Summary when a
 * summary exists or is being written, otherwise Transcript.
 */
export function defaultMeetingTab(
  sessionTab: 'summary' | 'transcript' | null,
  summary: unknown,
  summaryStatus: string | null | undefined,
): 'summary' | 'transcript' {
  if (sessionTab) return sessionTab;
  const pending = summaryStatus === 'pending' || summaryStatus === 'processing';
  return hasVisibleSummaryContent(summary) || pending ? 'summary' : 'transcript';
}
