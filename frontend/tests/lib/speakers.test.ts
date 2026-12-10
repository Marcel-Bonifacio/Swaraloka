import { describe, expect, test } from 'bun:test';
import { findResultMessage, liveSpeakerName, megabytes, startsTurn, transcriptLine } from '../../src/lib/speakers';

describe('liveSpeakerName', () => {
  test('names each side of the call', () => {
    expect(liveSpeakerName('mic')).toBe('Me');
    expect(liveSpeakerName('system')).toBe('Others');
  });

  test('has no name when the side is unknown', () => {
    expect(liveSpeakerName(undefined)).toBeUndefined();
    expect(liveSpeakerName('speaker')).toBeUndefined();
  });
});

describe('transcriptLine', () => {
  test('puts the name after the time', () => {
    expect(transcriptLine('[01:05]', 'Hello there', 'Ana')).toBe('[01:05] Ana: Hello there');
  });

  test('leaves the name out when there is none', () => {
    expect(transcriptLine('[01:05]', 'Hello there', undefined)).toBe('[01:05] Hello there');
    expect(transcriptLine('[01:05]', 'Hello there', '  ')).toBe('[01:05] Hello there');
  });
});

describe('startsTurn', () => {
  test('shows the name when the speaker changes', () => {
    expect(startsTurn(undefined, 'Me', true)).toBe(true);
    expect(startsTurn('Me', 'Me', false)).toBe(false);
    expect(startsTurn('Me', 'Others', false)).toBe(true);
    expect(startsTurn(undefined, 'Speaker 1', false)).toBe(true);
  });

  test('never shows an empty name', () => {
    expect(startsTurn('Me', undefined, false)).toBe(false);
    expect(startsTurn(undefined, undefined, true)).toBe(false);
  });
});

describe('findResultMessage', () => {
  test('describes what was found', () => {
    expect(findResultMessage({ lines: 40, speakers: 2, recognised: 1 })).toBe(
      'Recognised 1 person. 2 more voices to name.',
    );
    expect(findResultMessage({ lines: 40, speakers: 1, recognised: 0 })).toBe('Found 1 voice to name.');
    expect(findResultMessage({ lines: 40, speakers: 0, recognised: 3 })).toBe('Recognised 3 people.');
    expect(findResultMessage({ lines: 40, speakers: 0, recognised: 0 })).toBe('No new voices found.');
    expect(findResultMessage({ lines: 0, speakers: 0, recognised: 0 })).toBe(
      'No lines were long enough to tell voices apart.',
    );
  });
});

test('megabytes', () => {
  expect(megabytes(26_534_127)).toBe('26.5 MB');
});
