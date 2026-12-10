import { invoke } from '@tauri-apps/api/core';

/**
 * The UI's own on/off switches. Rust keeps them and only lets the UI touch these keys, so the
 * web view has no direct access to the app's settings files.
 */
export type UiPreferenceKey = 'show_recording_notification' | 'find_speakers_after_recording';

/** The saved value, or null when it was never set. */
export function getUiPreference(key: UiPreferenceKey): Promise<boolean | null> {
  return invoke<boolean | null>('ui_preference_get', { key });
}

export function setUiPreference(key: UiPreferenceKey, value: boolean): Promise<void> {
  return invoke<void>('ui_preference_set', { key, value });
}
