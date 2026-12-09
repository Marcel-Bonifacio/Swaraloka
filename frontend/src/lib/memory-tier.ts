export type MemoryTier = 'lite' | 'standard' | 'max';

/** One tier as reported by the native `get_memory_tier` command. */
export interface TierInfo {
  tier: MemoryTier;
  ceilingMb: number;
  speechProvider: string;
  speechModel: string;
  summaryModel: string;
}

export interface MemoryTierStatus {
  /** The user's choice; null when the tier is picked automatically. */
  chosen: MemoryTier | null;
  active: TierInfo;
  recommended: MemoryTier;
  totalRamGb: number;
  tiers: TierInfo[];
}

export const TIER_LABELS: Record<MemoryTier, string> = {
  lite: 'Lite',
  standard: 'Standard',
  max: 'Max',
};

export const TIER_DESCRIPTIONS: Record<MemoryTier, string> = {
  lite: 'Leaves the most room for other apps. Summaries of long meetings take longer.',
  standard: 'Suits most laptops with 16 GB of memory.',
  max: 'The most accurate transcripts and longest summaries. For 24 GB of memory or more.',
};

/** "about 4 GB" for a ceiling in MB. */
export function tierBudgetLabel(ceilingMb: number): string {
  return `about ${Math.round(ceilingMb / 1000)} GB`;
}

/** "16 GB" for a reported RAM size; rounds to the size printed on the box. */
export function ramLabel(totalRamGb: number): string {
  return `${Math.round(totalRamGb)} GB`;
}

const LOCAL_SPEECH_PROVIDERS = new Set(['parakeet', 'localWhisper']);

export interface ModelChoice {
  provider: string;
  model: string;
}

/**
 * Which of the tier's models to offer. Only models that run inside Swaraloka
 * are offered: someone using a cloud service or Ollama keeps their choice.
 */
export function tierModelOffer(
  tier: TierInfo,
  transcript: ModelChoice,
  summary: ModelChoice,
): { speech: boolean; summary: boolean } {
  return {
    speech:
      LOCAL_SPEECH_PROVIDERS.has(transcript.provider) &&
      (transcript.provider !== tier.speechProvider || transcript.model !== tier.speechModel),
    summary: summary.provider === 'builtin-ai' && summary.model !== tier.summaryModel,
  };
}
