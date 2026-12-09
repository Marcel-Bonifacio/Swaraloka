import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { EmptyStateSummary } from '../../src/components/EmptyStateSummary';

describe('empty summary state', () => {
  test('renders a persistent retryable error', () => {
    const html = renderToStaticMarkup(
      <EmptyStateSummary
        error="Summary request failed"
        hasModel
        onGenerate={() => {}}
      />,
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain('Summary request failed');
    expect(html).toContain('Try again');
  });

  test('offers to create a summary when nothing failed', () => {
    const html = renderToStaticMarkup(<EmptyStateSummary hasModel onGenerate={() => {}} />);

    expect(html).toContain('No summary yet');
    expect(html).toContain('Create summary');
    expect(html).not.toContain('role="alert"');
  });
});
