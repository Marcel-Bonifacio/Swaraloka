// Speaker names. Live lines carry the side of the call they came from ('mic' or 'system');
// saved lines carry a name from the database (`speaker_name`): a person, "Speaker 2", "Me"
// or "Others". See src-tauri/src/speakers/.

/** The name shown for a live line, from the side of the call it came from. */
export function liveSpeakerName(source: string | undefined): string | undefined {
  if (source === 'mic') return 'Me';
  if (source === 'system') return 'Others';
  return undefined;
}

/** One line of a plain-text transcript: "[01:23] Ana: text", or without a name if unknown. */
export function transcriptLine(time: string, text: string, speaker: string | undefined): string {
  const name = speaker?.trim();
  return name ? `${time} ${name}: ${text}` : `${time} ${text}`;
}

/** Whether a line starts a new speaker's turn, so the name is shown above it. */
export function startsTurn(previous: string | undefined, current: string | undefined, isFirst: boolean): boolean {
  if (!current) return false;
  return isFirst || previous !== current;
}

export interface Person {
  id: string;
  name: string;
  knowsVoice: boolean;
  lines: number;
}

export interface SpeakerModelStatus {
  downloaded: boolean;
  downloading: boolean;
  sizeBytes: number;
}

export interface FindSpeakersResult {
  lines: number;
  speakers: number;
  recognised: number;
}

/** A short sentence about what finding speakers did. */
export function findResultMessage(result: FindSpeakersResult): string {
  if (result.lines === 0) return 'No lines were long enough to tell voices apart.';
  const { speakers, recognised } = result;
  const known = `Recognised ${recognised} ${recognised === 1 ? 'person' : 'people'}`;
  const unnamed = `${speakers} ${speakers === 1 ? 'voice' : 'voices'} to name`;
  if (speakers > 0 && recognised > 0)
    return `${known}. ${speakers} more ${speakers === 1 ? 'voice' : 'voices'} to name.`;
  if (recognised > 0) return `${known}.`;
  if (speakers > 0) return `Found ${unnamed}.`;
  return 'No new voices found.';
}

/** "26.5 MB" */
export function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** Store and key for "find speakers after each recording" (on by default). */
export const FIND_AFTER_RECORDING_STORE = 'preferences.json';
export const FIND_AFTER_RECORDING_KEY = 'find_speakers_after_recording';

/**
 * After a recording is saved: finds speakers in the background when the voice model is
 * downloaded and the setting is on. Quiet on success; the meeting view refreshes itself.
 */
export async function findSpeakersAfterRecording(meetingId: string): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const { Store } = await import('@tauri-apps/plugin-store');
    const store = await Store.load(FIND_AFTER_RECORDING_STORE);
    if ((await store.get<boolean>(FIND_AFTER_RECORDING_KEY)) === false) return;
    const status = await invoke<SpeakerModelStatus>('speakers_model_status');
    if (!status.downloaded) return;
    await invoke<FindSpeakersResult>('api_find_speakers', { meetingId });
  } catch (error) {
    console.warn('Finding speakers after the recording failed:', error);
  }
}
