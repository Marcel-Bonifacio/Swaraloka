import { invoke } from '@tauri-apps/api/core';
import type { RecordingPreferences } from '@/components/RecordingSettings';

export interface DeviceChoice {
  micDevice: string | null;
  systemDevice: string | null;
}

/**
 * Saves the preferred microphone and system device through the same native preferences that
 * Settings > Recording uses, so a choice made elsewhere survives a restart and shows there too.
 * Returns the preferences as saved.
 */
export async function saveDevicePreferences(devices: DeviceChoice): Promise<RecordingPreferences> {
  const current = await invoke<RecordingPreferences>('get_recording_preferences');
  const next: RecordingPreferences = {
    ...current,
    device_selection_version: [
      devices.micDevice !== current.preferred_mic_device ? 1 : current.device_selection_version[0],
      devices.systemDevice !== current.preferred_system_device ? 1 : current.device_selection_version[1],
    ],
    preferred_mic_device: devices.micDevice,
    preferred_system_device: devices.systemDevice,
  };
  await invoke('set_recording_preferences', { preferences: next });
  return invoke<RecordingPreferences>('get_recording_preferences');
}
