import { describe, expect, test } from 'bun:test';
import { summaryTranscriptText, tidyLine } from '../../src/lib/summary-transcript';

describe('tidyLine', () => {
  test('takes out hesitations and the commas around them', () => {
    expect(tidyLine('Okay, um, let\'s get started.')).toBe('Okay, let\'s get started.');
    expect(tidyLine('Uh, yeah, so the flow is, um, ready for review.')).toBe('Yeah, so the flow is, ready for review.');
    expect(tidyLine('So uh I think hmm that works')).toBe('So I think that works');
    expect(tidyLine('It\'s at 180 megabytes, uh, mostly the model.')).toBe('It\'s at 180 megabytes, mostly the model.');
    expect(tidyLine('Thanks everyone, um, that\'s it.')).toBe('Thanks everyone, that\'s it.');
    expect(tidyLine('Um.')).toBe('');
    expect(tidyLine('so, um, yes')).toBe('so, yes');
  });

  test('leaves words that only look like hesitations', () => {
    expect(tidyLine('Wir treffen uns um drei Uhr.')).toBe('Wir treffen uns um drei Uhr.');
    expect(tidyLine('The drum, the umbrella and the human.')).toBe('The drum, the umbrella and the human.');
    expect(tidyLine('Ahead of time, uhura said ehm.')).toBe('Ahead of time, uhura said ehm.');
    expect(tidyLine('A 5 mm gap.')).toBe('A 5 mm gap.');
  });

  test('keeps a sentence said twice in a row once', () => {
    expect(tidyLine('Thank you. Thank you. Thank you.')).toBe('Thank you.');
    expect(tidyLine('Yes. No. Yes.')).toBe('Yes. No. Yes.');
  });
});

describe('summaryTranscriptText', () => {
  test('joins one speaker\'s lines into a turn and keeps its first time', () => {
    const text = summaryTranscriptText([
      { time: '[00:00]', speaker: 'Priya', text: 'Okay, um, let\'s start.' },
      { time: '[00:04]', speaker: 'Priya', text: 'First, the onboarding flow.' },
      { time: '[00:07]', speaker: 'Tom', text: 'It\'s ready.' },
    ]);
    expect(text).toBe('[00:00] Priya: Okay, let\'s start. First, the onboarding flow.\n[00:07] Tom: It\'s ready.');
  });

  test('drops lines written twice and lines left empty', () => {
    const text = summaryTranscriptText([
      { time: '[00:12]', speaker: 'Tom', text: 'We cut it to one screen.' },
      { time: '[00:16]', speaker: 'Tom', text: 'We cut it to one screen.' },
      { time: '[00:18]', speaker: 'Dana', text: 'Um.' },
      { time: '[00:20]', speaker: 'Priya', text: 'Nice.' },
    ]);
    expect(text).toBe('[00:12] Tom: We cut it to one screen.\n[00:20] Priya: Nice.');
  });

  test('keeps lines without a speaker apart', () => {
    const text = summaryTranscriptText([
      { time: '[00:00]', text: 'First.' },
      { time: '[00:05]', text: 'Second.' },
    ]);
    expect(text).toBe('[00:00] First.\n[00:05] Second.');
  });

  test('starts a new line once a turn gets long', () => {
    const long = 'word '.repeat(100).trim() + '.';
    const lines = summaryTranscriptText([
      { time: '[00:00]', speaker: 'A', text: long },
      { time: '[00:30]', speaker: 'A', text: long + ' More.' },
    ]).split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1].startsWith('[00:30] A: ')).toBe(true);
  });
});
