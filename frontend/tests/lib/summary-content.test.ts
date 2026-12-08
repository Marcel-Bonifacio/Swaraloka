import { describe, expect, test } from 'bun:test';
import { defaultMeetingTab, hasVisibleSummaryContent, parseSummaryContent, readSummaryMetadata } from '../../src/lib/summary-content';

describe('summary content validation', () => {
  test('accepts visible markdown and rejects whitespace or reasoning markers', () => {
    expect(hasVisibleSummaryContent({ markdown: '# Summary\nVisible' })).toBe(true);
    expect(hasVisibleSummaryContent({ markdown: '   ' })).toBe(false);
    expect(hasVisibleSummaryContent({ markdown: '<think>private</think>' })).toBe(false);
    expect(hasVisibleSummaryContent({
      markdown: '<thinking class="internal">private</thinking>',
    })).toBe(false);
    expect(hasVisibleSummaryContent({ markdown: '<thinker>Visible</thinker>' })).toBe(true);
  });

  test('validates BlockNote and legacy summary content', () => {
    expect(hasVisibleSummaryContent({ summary_json: [] })).toBe(false);
    expect(hasVisibleSummaryContent({
      summary_json: [{ content: [{ type: 'text', text: 'Visible' }] }],
    })).toBe(true);
    expect(hasVisibleSummaryContent({
      Decisions: { blocks: [{ content: '   ' }] },
    })).toBe(false);
    expect(hasVisibleSummaryContent({
      Decisions: { blocks: [{ content: 'Ship it' }] },
    })).toBe(true);
  });

  test('parses one historical double-encoded payload', () => {
    expect(parseSummaryContent('{"markdown":"Visible"}')).toEqual({ markdown: 'Visible' });
    expect(parseSummaryContent('{not json')).toBeNull();
  });

  test('rejects non-object payloads', () => {
    expect(hasVisibleSummaryContent(null)).toBe(false);
    expect(hasVisibleSummaryContent(['markdown'])).toBe(false);
    expect(hasVisibleSummaryContent('# Summary')).toBe(false);
    expect(parseSummaryContent('"plain"')).toBeNull();
  });

  test('reads summary metadata only from a well-typed object', () => {
    expect(readSummaryMetadata({
      markdown: 'x', MeetingName: 'Weekly', reasoning_stripped: true, normalization_fallback: true,
    })).toEqual({ meetingName: 'Weekly', reasoningStripped: true, normalizationFallback: true });
    expect(readSummaryMetadata({ markdown: 'x' })).toEqual({
      meetingName: null, reasoningStripped: false, normalizationFallback: false,
    });
    expect(readSummaryMetadata({ MeetingName: 42, reasoning_stripped: true })).toEqual({
      meetingName: null, reasoningStripped: false, normalizationFallback: false,
    });
    expect(readSummaryMetadata(null).meetingName).toBeNull();
  });
});

describe('defaultMeetingTab', () => {
  test('opens Summary when a summary exists', () => {
    expect(defaultMeetingTab(null, { markdown: '# Summary\nVisible' }, 'completed')).toBe('summary');
  });

  test('opens Summary while a summary is being written', () => {
    expect(defaultMeetingTab(null, null, 'pending')).toBe('summary');
    expect(defaultMeetingTab(null, null, 'processing')).toBe('summary');
  });

  test('opens Transcript when there is no summary', () => {
    expect(defaultMeetingTab(null, null, null)).toBe('transcript');
    expect(defaultMeetingTab(null, { markdown: '   ' }, 'completed')).toBe('transcript');
    expect(defaultMeetingTab(null, null, 'failed')).toBe('transcript');
  });

  test('keeps the tab picked last in this session', () => {
    expect(defaultMeetingTab('transcript', { markdown: 'Visible' }, 'completed')).toBe('transcript');
    expect(defaultMeetingTab('summary', null, null)).toBe('summary');
  });
});
