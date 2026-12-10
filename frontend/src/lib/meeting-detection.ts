// Meeting detection: the native side (src-tauri/src/meeting_detection) emits `meeting-detected`
// when another app starts using the microphone and no recording is running.

export const MEETING_DETECTED_EVENT = 'meeting-detected';
export const MEETING_DETECTED_TOAST = 'meeting-detected';

/** The offer's title, like "Zoom is using the microphone". */
export function detectedTitle(payload: unknown): string {
  const app = (payload as { app?: unknown } | null)?.app;
  const name = typeof app === 'string' ? app.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  return `${name || 'Another app'} is using the microphone`;
}
