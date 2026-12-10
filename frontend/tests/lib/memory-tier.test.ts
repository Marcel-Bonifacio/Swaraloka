import { describe, expect, test } from 'bun:test';

import {
  lowMemoryNotice,
  ramLabel,
  tierBudgetLabel,
  tierModelOffer,
  type TierInfo,
} from '../../src/lib/memory-tier';

const lite: TierInfo = {
  tier: 'lite',
  ceilingMb: 2000,
  speechProvider: 'localWhisper',
  speechModel: 'small-q5_1',
  summaryModel: 'qwen3.5:2b',
};

describe('memory tier', () => {
  test('labels the budget and RAM in whole gigabytes', () => {
    expect(tierBudgetLabel(2000)).toBe('about 2 GB');
    expect(tierBudgetLabel(8000)).toBe('about 8 GB');
    expect(ramLabel(15.8)).toBe('16 GB');
    expect(ramLabel(8)).toBe('8 GB');
  });

  test('offers nothing when the tier models are already in use', () => {
    expect(
      tierModelOffer(lite, { provider: 'localWhisper', model: 'small-q5_1' }, { provider: 'builtin-ai', model: 'qwen3.5:2b' }),
    ).toEqual({ speech: false, summary: false });
  });

  test('offers the tier models in place of other local models', () => {
    expect(
      tierModelOffer(
        lite,
        { provider: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8' },
        { provider: 'builtin-ai', model: 'qwen3.5:4b' },
      ),
    ).toEqual({ speech: true, summary: true });
    // Same provider, different model.
    expect(
      tierModelOffer(lite, { provider: 'localWhisper', model: 'large-v3' }, { provider: 'builtin-ai', model: 'qwen3.5:2b' }).speech,
    ).toBeTrue();
  });

  test('keeps cloud services and Ollama as chosen', () => {
    expect(
      tierModelOffer(lite, { provider: 'deepgram', model: 'nova' }, { provider: 'ollama', model: 'llama3.2' }),
    ).toEqual({ speech: false, summary: false });
    expect(
      tierModelOffer(lite, { provider: 'openai', model: 'whisper-1' }, { provider: 'claude', model: 'any' }),
    ).toEqual({ speech: false, summary: false });
  });

  test('low-memory notice depends on whether a recording is running', () => {
    expect(lowMemoryNotice({ availableMb: 400, recording: true }).description).toContain('recording');
    expect(lowMemoryNotice({ availableMb: 400, recording: false }).description).toContain('Lite');
  });
});
