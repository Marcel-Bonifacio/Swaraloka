import { describe, expect, it } from 'bun:test';
import {
  checkMessage,
  describeActivity,
  keyStoreName,
  retentionChoices,
  RETENTION_CHOICES,
  sweepSummary,
} from '../../src/lib/privacy';

describe('privacy wording', () => {
  it('summarises what a retention change deletes', () => {
    expect(sweepSummary({ meetings: 0, recordings: 0 })).toBeNull();
    expect(sweepSummary({ meetings: 1, recordings: 0 })).toBe('1 meeting');
    expect(sweepSummary({ meetings: 3, recordings: 1 })).toBe('3 meetings and 1 recording');
    expect(sweepSummary({ meetings: 0, recordings: 2 })).toBe('2 recordings');
  });

  it('keeps a day count set elsewhere selectable', () => {
    expect(retentionChoices(30)).toBe(RETENTION_CHOICES);
    expect(retentionChoices(null)).toBe(RETENTION_CHOICES);
    expect(retentionChoices(45).at(-1)).toEqual({ days: 45, label: 'After 45 days' });
  });

  it('says whether a transcript left the computer', () => {
    expect(describeActivity({ action: 'summary.requested', actor: 'you', details: { provider: 'openai' } })).toBe(
      'Sent a transcript to OpenAI for a summary',
    );
    expect(describeActivity({ action: 'summary.requested', actor: 'you', details: { provider: 'builtin-ai' } })).toBe(
      'Summarised a meeting with the built-in model',
    );
  });

  it('describes deletions without their content', () => {
    const line = describeActivity({
      action: 'meeting.deleted',
      actor: 'app',
      details: { meetingDate: '2026-11-02T09:00:00Z', reason: 'kept long enough' },
    });
    expect(line).toStartWith('Deleted the meeting from ');
    expect(line).toEndWith(', kept long enough');
    expect(describeActivity({ action: 'meeting.deleted', actor: 'you', details: { reason: 'deleted' } })).toBe(
      'Deleted a meeting',
    );
    expect(
      describeActivity({ action: 'recording.deleted', actor: 'app', details: { reason: 'kept long enough' } }),
    ).toBe('Deleted an old recording, kept its transcript');
  });

  it('describes settings, downloads and unknown actions', () => {
    expect(describeActivity({ action: 'key.saved', actor: 'you', details: { provider: 'groq' } })).toBe(
      'Saved an API key for Groq',
    );
    expect(
      describeActivity({
        action: 'provider.changed',
        actor: 'you',
        details: { use: 'transcription', provider: 'parakeet' },
      }),
    ).toBe('Transcription now uses Parakeet');
    expect(
      describeActivity({ action: 'model.downloaded', actor: 'you', details: { kind: 'whisper', model: 'base' } }),
    ).toBe('Downloaded the Whisper model base');
    expect(describeActivity({ action: 'something.new', actor: 'app', details: null })).toBe('something.new');
  });

  it('reports the check result', () => {
    expect(checkMessage({ entries: 0, intact: true, firstBroken: null })).toBe('Nothing logged yet.');
    expect(checkMessage({ entries: 1, intact: true, firstBroken: null })).toBe('The one entry checks out.');
    expect(checkMessage({ entries: 9, intact: false, firstBroken: 4 })).toBe(
      'Entry 4 was changed or removed after it was logged.',
    );
  });

  it('names the key store per platform', () => {
    expect(keyStoreName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('your Keychain');
    expect(keyStoreName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('Windows Credential Manager');
  });
});
