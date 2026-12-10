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
/**
 * Starts the second pass for a just-saved meeting, if one is chosen. `afterwards` runs once the
 * pass has ended, or right away when no pass starts.
 */
export async function startSecondPass(
  meetingId: string,
  folderPath: string | null,
  afterwards?: () => unknown,
): Promise<boolean> {
  let stopListening: (() => void) | null = null;
  if (afterwards) {
    try {
      // Listen before starting, so a pass that ends quickly isn't missed.
      const { listen } = await import('@tauri-apps/api/event');
      stopListening = await listen<{ meeting_id: string }>('second-pass-finished', ({ payload }) => {
        if (payload.meeting_id !== meetingId) return;
        stopListening?.();
        void afterwards();
      });
    } catch (error) {
      console.warn('Could not follow the second pass:', error);
    }
  }
  const started = await tryStartSecondPass(meetingId, folderPath);
  if (afterwards && (!started || !stopListening)) {
    stopListening?.();
    void afterwards();
  }
  return started;
}

async function tryStartSecondPass(meetingId: string, folderPath: string | null): Promise<boolean> {
  if (!folderPath) return false;
  try {
    const [settings, live] = await Promise.all([
      invoke<TuningSettings>('tuning_get_settings'),
      invoke<{ provider?: string; model?: string } | null>('api_get_transcript_config'),
    ]);
    if (!shouldRunSecondPass(settings.secondPass, live)) return false;
    // Rust finds the meeting's folder itself; the path here only says a recording was saved.
    const started = await invoke<boolean>('tuning_start_second_pass', { meetingId });
    if (started) markSummaryOwed(meetingId);
    return started;
  } catch (error) {
    console.warn('Second pass not started:', error);
    return false;
  }
}

// Meetings whose automatic summary waits for the second pass. Kept across pages, so the summary
// is still made if the meeting page is closed while the pass runs.
const SUMMARY_OWED_KEY = 'swaraloka.summaryAfterSecondPass';

function owedIds(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage?.getItem(SUMMARY_OWED_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function saveOwedIds(ids: string[]): void {
  try {
    window.localStorage?.setItem(SUMMARY_OWED_KEY, JSON.stringify(ids.slice(-20)));
  } catch {
    // Storage unavailable: the summary then only follows while the page stays open.
  }
}

export function markSummaryOwed(meetingId: string): void {
  saveOwedIds([...owedIds().filter((id) => id !== meetingId), meetingId]);
}

export function isSummaryOwed(meetingId: string): boolean {
  return owedIds().includes(meetingId);
}

export function clearSummaryOwed(meetingId: string): void {
  const ids = owedIds();
  if (ids.includes(meetingId)) saveOwedIds(ids.filter((id) => id !== meetingId));
}
