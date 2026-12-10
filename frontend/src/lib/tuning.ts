import { invoke } from '@tauri-apps/api/core';

/** A name or term, and other spellings transcripts tend to use for it. */
export interface VocabularyWord {
  term: string;
  heardAs: string[];
}

/** The model for the second pass. `provider` is 'whisper' or 'parakeet'. */
export interface SecondPass {
  provider: string;
  model: string;
}

export interface TuningSettings {
  words: VocabularyWord[];
  secondPass: SecondPass | null;
}

export const MAX_WORDS = 200;
export const MAX_TERM_LENGTH = 60;

/** "swara loka, sward loca" → ['swara loka', 'sward loca'] */
export function parseHeardAs(text: string): string[] {
  const seen = new Set<string>();
  return text
    .split(',')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter((part) => part.length >= 2 && !seen.has(part.toLowerCase()) && seen.add(part.toLowerCase()));
}

/** The provider name the model lists use for a saved transcription config. */
export function modelListProvider(configProvider: string | null | undefined): 'whisper' | 'parakeet' | null {
  if (configProvider === 'localWhisper' || configProvider === 'whisper') return 'whisper';
  if (configProvider === 'parakeet') return 'parakeet';
  return null;
}

/** A second pass only makes sense with a different model from the one used while recording. */
export function shouldRunSecondPass(
  secondPass: SecondPass | null,
  live: { provider?: string | null; model?: string | null } | null,
): boolean {
  if (!secondPass) return false;
  return !(modelListProvider(live?.provider) === secondPass.provider && live?.model === secondPass.model);
}

export const secondPassKey = (choice: SecondPass) => `${choice.provider}:${choice.model}`;

/**
 * Starts the second pass for a meeting that was just saved, when one is chosen.
 * Returns whether it started.
 */
export async function startSecondPass(meetingId: string, folderPath: string | null): Promise<boolean> {
  if (!folderPath) return false;
  try {
    const [settings, live] = await Promise.all([
      invoke<TuningSettings>('tuning_get_settings'),
      invoke<{ provider?: string; model?: string } | null>('api_get_transcript_config'),
    ]);
    if (!shouldRunSecondPass(settings.secondPass, live)) return false;
    return await invoke<boolean>('tuning_start_second_pass', { meetingId, folderPath });
  } catch (error) {
    console.warn('Second pass not started:', error);
    return false;
  }
}
