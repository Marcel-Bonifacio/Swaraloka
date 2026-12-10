import { useEffect, useId, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { DeviceSelection, SelectedDevices } from '@/components/DeviceSelection';
import { PathText, SettingsRow, SettingsSection } from '@/components/molecules/settings-section';
import { OpenFolderButton, openDataFolder } from '@/components/PreferenceSettings';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { useConfig } from '@/contexts/ConfigContext';

export interface RecordingPreferences {
  device_selection_version: [number, number];
  save_folder: string;
  auto_save: boolean;
  file_format: string;
  preferred_mic_device: string | null;
  preferred_system_device: string | null;
  /** Offer to record when another app starts using the microphone. */
  detect_meetings: boolean;
}

interface RecordingSettingsProps {
  onSave?: (preferences: RecordingPreferences) => void;
}

const NOTIFICATION_STORE = 'preferences.json';
const NOTIFICATION_KEY = 'show_recording_notification';

export function RecordingSettings({ onSave }: RecordingSettingsProps) {
  const [preferences, setPreferences] = useState<RecordingPreferences>({
    save_folder: '',
    auto_save: true,
    file_format: 'mp4',
    device_selection_version: [1, 1],
    preferred_mic_device: null,
    preferred_system_device: null,
    detect_meetings: true,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showRecordingNotification, setShowRecordingNotification] = useState(true);
  const { isRecording } = useRecordingState();
  const { setSelectedDevices } = useConfig();
  const autoSaveId = useId();
  const detectId = useId();
  const notificationId = useId();

  // Load recording preferences on mount.
  useEffect(() => {
    const loadPreferences = async () => {
      try {
        const prefs = await invoke<RecordingPreferences>('get_recording_preferences');
        setPreferences(prefs);
      } catch (error) {
        console.error('Failed to load recording preferences:', error);
        toast.error("Couldn't load recording settings.", { description: String(error) });
        // Fall back to the default folder path.
        try {
          const defaultPath = await invoke<string>('get_default_recordings_folder_path');
          setPreferences((prev) => ({ ...prev, save_folder: defaultPath }));
        } catch (defaultError) {
          console.error('Failed to get default folder path:', defaultError);
        }
      } finally {
        setLoading(false);
      }
    };

    loadPreferences();
  }, []);

  // Load the recording-start reminder preference (plugin store).
  useEffect(() => {
    const loadNotificationPref = async () => {
      try {
        const { Store } = await import('@tauri-apps/plugin-store');
        const store = await Store.load(NOTIFICATION_STORE);
        const show = (await store.get<boolean>(NOTIFICATION_KEY)) ?? true;
        setShowRecordingNotification(show);
      } catch (error) {
        console.error('Failed to load notification preference:', error);
      }
    };
    loadNotificationPref();
  }, []);

  const savePreferences = async (prefs: RecordingPreferences) => {
    setSaving(true);
    try {
      await invoke('set_recording_preferences', { preferences: prefs });
      const saved = await invoke<RecordingPreferences>('get_recording_preferences');
      setPreferences(saved);
      setSelectedDevices({ micDevice: saved.preferred_mic_device, systemDevice: saved.preferred_system_device });
      onSave?.(saved);
      // No success toast: the switches and device menus already show the saved choice.
    } catch (error) {
      console.error('Failed to save recording preferences:', error);
      toast.error("Couldn't save recording settings.", {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleAutoSaveToggle = async (enabled: boolean) => {
    const newPreferences = { ...preferences, auto_save: enabled };
    setPreferences(newPreferences);
    await savePreferences(newPreferences);
  };

  const handleDetectToggle = async (enabled: boolean) => {
    const newPreferences = { ...preferences, detect_meetings: enabled };
    setPreferences(newPreferences);
    await savePreferences(newPreferences);
  };

  const handleDeviceChange = async (devices: SelectedDevices) => {
    const newPreferences: RecordingPreferences = {
      ...preferences,
      device_selection_version: [
        devices.micDevice !== preferences.preferred_mic_device ? 1 : preferences.device_selection_version[0],
        devices.systemDevice !== preferences.preferred_system_device ? 1 : preferences.device_selection_version[1],
      ],
      preferred_mic_device: devices.micDevice,
      preferred_system_device: devices.systemDevice,
    };
    setPreferences(newPreferences);
    // Keep the in-memory selection used by the start path in sync with what is saved to disk.
    setSelectedDevices(devices);
    await savePreferences(newPreferences);
  };

  const handleNotificationToggle = async (enabled: boolean) => {
    try {
      setShowRecordingNotification(enabled);
      const { Store } = await import('@tauri-apps/plugin-store');
      const store = await Store.load(NOTIFICATION_STORE);
      await store.set(NOTIFICATION_KEY, enabled);
      await store.save();
    } catch (error) {
      console.error('Failed to save notification preference:', error);
      toast.error("Couldn't save the setting.");
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-8" aria-busy="true" aria-label="Loading recording settings">
        <div className="flex flex-col gap-2">
          <div className="h-4 w-24 rounded-sm bg-fill" />
          <div className="h-32 rounded-card bg-fill" />
        </div>
        <div className="flex flex-col gap-2">
          <div className="h-4 w-24 rounded-sm bg-fill" />
          <div className="h-40 rounded-card bg-fill" />
        </div>
      </div>
    );
  }

  const format = preferences.file_format.toUpperCase();

  return (
    <div className="flex flex-col gap-8">
      <SettingsSection title="Audio">
        <SettingsRow
          htmlFor={autoSaveId}
          title="Save audio"
          description={
            preferences.auto_save
              ? 'Keep an audio file of each recording.'
              : 'Recordings keep only the transcript, with no audio file.'
          }
          control={
            <Switch
              id={autoSaveId}
              checked={preferences.auto_save}
              onCheckedChange={handleAutoSaveToggle}
              disabled={saving}
            />
          }
        />
        {preferences.auto_save ? (
          <>
            <SettingsRow
              title="Folder"
              control={<OpenFolderButton onClick={() => void openDataFolder('recordings')} />}
            >
              <PathText path={preferences.save_folder} placeholder="Default folder" />
            </SettingsRow>
            <SettingsRow
              title="Format"
              description="Each meeting gets its own folder, named after the meeting and its date, with the audio inside."
              value={format}
            />
          </>
        ) : null}
        <SettingsRow
          htmlFor={notificationId}
          title="Recording reminder"
          description="When a recording starts, show a reminder to let everyone know."
          control={
            <Switch
              id={notificationId}
              checked={showRecordingNotification}
              onCheckedChange={handleNotificationToggle}
            />
          }
        />
      </SettingsSection>

      <SettingsSection title="Calls">
        <SettingsRow
          htmlFor={detectId}
          title="Offer to record calls"
          description="When another app, like Zoom, Teams or a browser, starts using the microphone, ask whether to record. Swaraloka only checks which apps use the microphone, never what they hear."
          control={
            <Switch
              id={detectId}
              checked={preferences.detect_meetings ?? true}
              onCheckedChange={handleDetectToggle}
              disabled={saving}
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        title="Devices"
        description={
          isRecording
            ? "Devices can't be changed during a recording. Stop the recording to change them."
            : 'Used for new recordings. Default follows your system setting.'
        }
        card={false}
      >
        <DeviceSelection
          selectedDevices={{
            micDevice: preferences.preferred_mic_device,
            systemDevice: preferences.preferred_system_device,
          }}
          onDeviceChange={handleDeviceChange}
          disabled={saving || isRecording}
        />
      </SettingsSection>
    </div>
  );
}
