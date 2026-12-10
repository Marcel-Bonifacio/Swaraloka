import { describe, expect, test } from 'bun:test';
import { detectedTitle } from '../../src/lib/meeting-detection';

describe('meeting detection', () => {
  test('names the app using the microphone', () => {
    expect(detectedTitle({ app: 'Zoom' })).toBe('Zoom is using the microphone');
    expect(detectedTitle({ app: '  Microsoft\n Teams ' })).toBe('Microsoft Teams is using the microphone');
  });

  test('falls back when the name is missing or odd', () => {
    expect(detectedTitle(null)).toBe('Another app is using the microphone');
    expect(detectedTitle({ app: 42 })).toBe('Another app is using the microphone');
    expect(detectedTitle({ app: '   ' })).toBe('Another app is using the microphone');
    expect(detectedTitle({ app: 'x'.repeat(100) })).toBe(`${'x'.repeat(60)} is using the microphone`);
  });
});
