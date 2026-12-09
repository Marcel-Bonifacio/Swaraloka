import { describe, expect, test } from 'bun:test';
import {
  buildMeetingMarkdown,
  alignHeadings,
  escapeMarkdownText,
  exportProblem,
  formatTranscriptTime,
} from '../../src/lib/meeting-export';

describe('meeting export', () => {
  test('times count from the start of the recording', () => {
    expect(formatTranscriptTime(0)).toBe('[00:00]');
    expect(formatTranscriptTime(245.9)).toBe('[04:05]');
    expect(formatTranscriptTime(3723)).toBe('[1:02:03]');
  });

  test('transcript text stays plain text', () => {
    expect(escapeMarkdownText('Use *stars* and <tags> | pipes\n  here')).toBe(
      'Use \\*stars\\* and \\<tags\\> \\| pipes here',
    );
  });

  test('summary headings line up under the meeting title, code blocks stay as they are', () => {
    expect(alignHeadings('# Notes\n## Decisions\n```\n# not a heading\n```\n#hashtag')).toBe(
      '## Notes\n### Decisions\n```\n# not a heading\n```\n#hashtag',
    );
    expect(alignHeadings('### Notes\n#### Detail')).toBe('## Notes\n### Detail');
    expect(alignHeadings('## Notes')).toBe('## Notes');
    expect(alignHeadings('No headings')).toBe('No headings');
  });

  test('builds title, details, summary and transcript', () => {
    const markdown = buildMeetingMarkdown({
      title: '  Weekly   sync ',
      date: '9 Dec 2026, 10:00',
      duration: '42 min',
      summaryMarkdown: '# Summary\nShipped **search**.',
      transcript: [
        { text: 'Hello everyone.', audio_start_time: 1 },
        { text: '   ', audio_start_time: 3 },
        { text: 'Older line', timestamp: '10:00:05' },
      ],
    });
    expect(markdown).toBe(
      [
        '# Weekly sync',
        '',
        '9 Dec 2026, 10:00 · 42 min',
        '',
        '## Summary\nShipped **search**.',
        '',
        '## Transcript',
        '',
        '[00:01] Hello everyone.  \n[10:00:05] Older line',
        '',
      ].join('\n'),
    );
  });

  test('titles are text, not markup', () => {
    expect(buildMeetingMarkdown({ title: '__init__ <draft> on C#' }).split('\n')[0]).toBe(
      '# \\_\\_init\\_\\_ \\<draft\\> on C#',
    );
  });

  test('parts that are left out are not written', () => {
    expect(buildMeetingMarkdown({ title: '', summaryMarkdown: 'Only this.' })).toBe(
      '# Untitled\n\n## Summary\n\nOnly this.\n',
    );
    expect(buildMeetingMarkdown({ title: 'Call', transcript: [] })).toBe(
      '# Call\n\n## Transcript\n\n*No transcript.*\n',
    );
  });

  test('needs the summary or the transcript', () => {
    expect(exportProblem(false, false)).toBe('Choose the summary, the transcript or both.');
    expect(exportProblem(true, false)).toBeNull();
    expect(exportProblem(false, true)).toBeNull();
  });
});
