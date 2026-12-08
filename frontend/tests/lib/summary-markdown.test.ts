import { describe, expect, test } from 'bun:test';
import {
  blockNoteToMarkdown,
  buildSummarySavePayload,
  cleanSummaryMarkdown,
  detectSummaryFormat,
  legacySectionsToMarkdown,
  summaryToMarkdown,
  validateSummaryMarkdown,
} from '../../src/lib/summary-markdown';
import { hasVisibleSummaryContent } from '../../src/lib/summary-content';

const text = (value: string, styles: Record<string, boolean> = {}) => ({ type: 'text', text: value, styles });

describe('blockNoteToMarkdown', () => {
  test('converts headings, paragraphs and inline styles', () => {
    const markdown = blockNoteToMarkdown([
      { id: '1', type: 'heading', props: { level: 2 }, content: [text('Decisions', { bold: true })] },
      {
        id: '2',
        type: 'paragraph',
        content: [
          text('Ship '),
          text('it', { italic: true }),
          text(' now ', { bold: true }),
          text('old', { strike: true }),
          text(' '),
          text('npm i', { code: true }),
        ],
      },
      { id: '3', type: 'paragraph', content: [] },
      { id: '4', type: 'quote', content: [text('Quoted')] },
    ]);
    expect(markdown).toBe('## **Decisions**\n\nShip *it* **now** ~~old~~ `npm i`\n\n> Quoted');
  });

  test('keeps list items together, numbers runs and nests children', () => {
    const markdown = blockNoteToMarkdown([
      {
        id: 'a',
        type: 'bulletListItem',
        content: [text('Parent '), { type: 'link', href: 'https://example.com', content: [text('link')] }],
        children: [{ id: 'b', type: 'bulletListItem', content: [text('Child')] }],
      },
      { id: 'c', type: 'checkListItem', props: { checked: true }, content: [text('Done')] },
      { id: 'd', type: 'checkListItem', props: { checked: false }, content: [text('Open')] },
      { id: 'e', type: 'paragraph', content: [text('Between')] },
      { id: 'f', type: 'numberedListItem', props: { start: 3 }, content: [text('Third')] },
      { id: 'g', type: 'numberedListItem', content: [text('Fourth')] },
    ]);
    expect(markdown).toBe(
      '- Parent [link](https://example.com)\n  - Child\n- [x] Done\n- [ ] Open\n\nBetween\n\n3. Third\n4. Fourth',
    );
  });

  test('converts tables, code blocks and media blocks', () => {
    const markdown = blockNoteToMarkdown([
      {
        id: 't',
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [
            { cells: [[text('Owner', { bold: true })], [text('Blocker')]] },
            { cells: [{ type: 'tableCell', content: [text('Ana')] }, [text('a|b')]] },
          ],
        },
      },
      { id: 'c', type: 'codeBlock', props: { language: 'ts' }, content: [text('const x = 1;')] },
      { id: 'i', type: 'image', props: { url: 'https://example.com/a.png', caption: 'Chart' } },
      { id: 'f', type: 'file', props: { url: 'https://example.com/a.pdf', name: 'Notes' } },
    ]);
    expect(markdown).toBe(
      '| **Owner** | Blocker |\n| --- | --- |\n| Ana | a\\|b |\n\n```ts\nconst x = 1;\n```\n\n'
        + '![Chart](https://example.com/a.png)\n\n[Notes](https://example.com/a.pdf)',
    );
  });

  test('ignores invalid input', () => {
    expect(blockNoteToMarkdown(null)).toBe('');
    expect(blockNoteToMarkdown([null, 'x', { type: 'paragraph' }])).toBe('');
  });
});

describe('legacySectionsToMarkdown', () => {
  test('follows _section_order, maps block types and skips blank blocks', () => {
    const markdown = legacySectionsToMarkdown({
      MeetingName: 'Weekly sync',
      _section_order: ['Decisions', 'Agenda'],
      Agenda: { title: 'Agenda', blocks: [{ id: 'a', type: 'text', content: 'Plan Q1', color: 'default' }] },
      Decisions: {
        title: 'Decisions',
        blocks: [
          { id: 'h', type: 'heading1', content: 'Product' },
          { id: 'd1', type: 'bullet', content: 'Ship it', color: 'gray' },
          { id: 'd2', type: 'bullet', content: 'Hire' },
          { id: 'd3', type: 'bullet', content: '   ' },
          { id: 'h2', type: 'heading2', content: 'Later' },
        ],
      },
      Empty: { title: 'Empty', blocks: [] },
    });
    expect(markdown).toBe('## Decisions\n\n### Product\n\n- Ship it\n- Hire\n\n#### Later\n\n## Agenda\n\nPlan Q1');
  });

  test('uses object order and the key as title when the order or title is missing', () => {
    expect(legacySectionsToMarkdown({ Decisions: { blocks: [{ content: 'Ship it' }] } })).toBe(
      '## Decisions\n\nShip it',
    );
  });
});

describe('summaryToMarkdown and detectSummaryFormat', () => {
  test('prefers non-blank markdown, then BlockNote JSON, then legacy sections', () => {
    const blocks = [{ id: '1', type: 'paragraph', content: [text('From blocks')] }];
    expect(detectSummaryFormat({ markdown: '## A', summary_json: blocks })).toBe('markdown');
    expect(summaryToMarkdown({ markdown: '## A', summary_json: blocks })).toBe('## A');
    expect(detectSummaryFormat({ markdown: '  ', summary_json: blocks })).toBe('blocknote');
    expect(summaryToMarkdown({ summary_json: blocks })).toBe('From blocks');
    expect(detectSummaryFormat({ Decisions: { blocks: [{ content: 'Ship it' }] } })).toBe('legacy');
    expect(detectSummaryFormat(null)).toBe('empty');
    expect(summaryToMarkdown({ summary_json: [] })).toBe('');
  });
});

describe('cleanSummaryMarkdown and validateSummaryMarkdown', () => {
  test('mirrors the Rust cleaner', () => {
    expect(cleanSummaryMarkdown('<think>hidden</think>\n## Visible\n')).toBe('## Visible');
    expect(cleanSummaryMarkdown('```markdown\n## Inside\n```')).toBe('## Inside');
    expect(cleanSummaryMarkdown('```\nplain\n```')).toBe('plain');
    expect(cleanSummaryMarkdown('  text  ')).toBe('text');
  });

  test('rejects empty text and reasoning markers', () => {
    expect(validateSummaryMarkdown('## Done')).toEqual({ ok: true });
    expect(validateSummaryMarkdown('   \n ')).toMatchObject({ ok: false, reason: 'empty' });
    expect(validateSummaryMarkdown('```\n```')).toMatchObject({ ok: false, reason: 'empty' });
    expect(validateSummaryMarkdown('a <think>x</think>')).toMatchObject({ ok: false, reason: 'reasoning' });
    expect(validateSummaryMarkdown('<thinking class="x">')).toMatchObject({ ok: false, reason: 'reasoning' });
    expect(validateSummaryMarkdown('<thinker>fine</thinker>')).toEqual({ ok: true });
  });
});

describe('buildSummarySavePayload', () => {
  test('keeps generated metadata and drops stale formats', () => {
    const original = {
      markdown: 'old',
      summary_json: [{ id: '1', type: 'paragraph', content: [text('old')] }],
      english_cache: { markdown: 'English', output_language: 'French' },
      reasoning_stripped: true,
      normalization_fallback: false,
      MeetingName: 'Weekly',
      Decisions: { blocks: [{ content: 'old' }] },
    };
    const payload = buildSummarySavePayload(original, '## New');
    expect(payload).toEqual({
      markdown: '## New',
      english_cache: { markdown: 'English', output_language: 'French' },
      reasoning_stripped: true,
      normalization_fallback: false,
    });
    expect(hasVisibleSummaryContent(payload)).toBe(true);
  });

  test('works without an original summary', () => {
    expect(buildSummarySavePayload(null, 'Text')).toEqual({ markdown: 'Text' });
  });
});
