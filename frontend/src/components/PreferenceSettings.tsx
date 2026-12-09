import { useEffect, useId, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { PathText, SettingsRow, SettingsSection } from '@/components/molecules/settings-section';
import { useConfig, type NotificationSettings } from '@/contexts/ConfigContext';
import { usePlatform } from '@/hooks/usePlatform';

type FolderType = 'database' | 'models' | 'recordings';

const OPEN_FOLDER_COMMAND: Record<FolderType, string> = {
  database: 'open_database_folder',
  models: 'open_models_folder',
  recordings: 'open_recordings_folder',
};

/** Open one of the app's data folders in the system file manager. */
export async function openDataFolder(folderType: FolderType) {
  try {
    await invoke(OPEN_FOLDER_COMMAND[folderType]);
  } catch (error) {
    console.error(`Failed to open ${folderType} folder:`, error);
    toast.error("Couldn't open the folder.", { description: String(error) });
  }
}

/** "Show in Finder" on macOS, "Show in Explorer" on Windows, "Open folder" elsewhere. */
export function useShowFolderLabel(): string {
  const platform = usePlatform();
  if (platform === 'macos') return 'Show in Finder';
  if (platform === 'windows') return 'Show in Explorer';
  return 'Open folder';
}

export function OpenFolderButton({ onClick, label }: { onClick: () => void; label?: string }) {
  const platformLabel = useShowFolderLabel();
  return (
    <Button variant="secondary" size="sm" type="button" onClick={onClick}>
      {label ?? platformLabel}
    </Button>
  );
}

/** General > Notifications: the native start/stop notifications. */
export function NotificationPreferences() {
  const { notificationSettings, isLoadingPreferences, loadPreferences, updateNotificationSettings } = useConfig();
  const switchId = useId();
  // Local value used while settings are unavailable, or while a change is being saved.
  const [localValue, setLocalValue] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  // Lazy load preferences (only loads if not already cached).
  useEffect(() => {
    loadPreferences();
  }, [loadPreferences]);

  const prefs = notificationSettings?.notification_preferences;
  const savedValue = prefs ? prefs.show_recording_started && prefs.show_recording_stopped : null;
  const enabled = localValue ?? savedValue ?? true;

  const handleToggle = async (next: boolean) => {
    setLocalValue(next);
    // Without loaded settings there is nothing to save; the switch only changes locally.
    if (!notificationSettings?.notification_preferences) return;

    const updatedSettings: NotificationSettings = {
      ...notificationSettings,
      notification_preferences: {
        ...notificationSettings.notification_preferences,
        show_recording_started: next,
        show_recording_stopped: next,
      },
    };
    setSaving(true);
    try {
      await updateNotificationSettings(updatedSettings);
      setLocalValue(null);
    } catch (error) {
      console.error('Failed to update notification settings:', error);
      setLocalValue(null);
      toast.error("Couldn't save the notification setting.", { description: String(error) });
    } finally {
      setSaving(false);
    }
  };

  const loading = isLoadingPreferences && !notificationSettings;

  return (
    <SettingsSection title="Notifications">
      <SettingsRow
        htmlFor={switchId}
        title="Recording notifications"
        description="Show a notification when a recording starts or stops."
        control={
          loading ? (
            <Spinner size={16} label="Loading" />
          ) : (
            <Switch id={switchId} checked={enabled} onCheckedChange={handleToggle} disabled={saving} />
          )
        }
      />
    </SettingsSection>
  );
}

/** Storage: where recordings, the database and models live, each with a Show in Finder button. */
export function StorageLocationsSettings() {
  const { storageLocations, loadPreferences } = useConfig();

  useEffect(() => {
    loadPreferences();
  }, [loadPreferences]);

  const rows: { type: FolderType; title: string; description: string; path?: string }[] = [
    {
      type: 'recordings',
      title: 'Recordings',
      description: 'Audio files saved when a recording stops.',
      path: storageLocations?.recordings,
    },
    {
      type: 'database',
      title: 'Database',
      description: 'Meetings, transcripts and summaries.',
      path: storageLocations?.database,
    },
    {
      type: 'models',
      title: 'Models',
      description: 'Downloaded Whisper models.',
      path: storageLocations?.models,
    },
  ];

  return (
    <SettingsSection
      title="Locations"
      description="Everything stays on this computer. The database and models share the app data folder."
    >
      {rows.map((row) => (
        <SettingsRow
          key={row.type}
          title={row.title}
          description={row.description}
          control={<OpenFolderButton onClick={() => void openDataFolder(row.type)} />}
        >
          <PathText path={row.path} />
        </SettingsRow>
      ))}
    </SettingsSection>
  );
}

/** Notifications and storage locations together (used by the legacy Preferences dialog). */
export function PreferenceSettings() {
  return (
    <div className="flex flex-col gap-8">
      <NotificationPreferences />
      <StorageLocationsSettings />
    </div>
  );
}
