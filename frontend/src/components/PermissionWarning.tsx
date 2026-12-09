import { invoke } from '@tauri-apps/api/core';
import { useIsLinux, usePlatform } from '@/hooks/usePlatform';
import { textLinkClasses } from '@/components/ui/button';

interface PermissionWarningProps {
  hasMicrophone: boolean;
  hasSystemAudio: boolean;
  onRecheck: () => void;
  isRechecking?: boolean;
}

const LINK = textLinkClasses;

/**
 * Shown in the Home recorder card when no microphone or no system-audio device is available
 * (not on Linux). One plain line per problem plus the actions that fix it: a missing microphone
 * is an error (red line), missing system audio is a quiet grey note.
 */
export function PermissionWarning({
  hasMicrophone,
  hasSystemAudio,
  onRecheck,
  isRechecking = false,
}: PermissionWarningProps) {
  const isLinux = useIsLinux();
  const platform = usePlatform();

  // Don't show on Linux - permission handling is not needed
  if (isLinux) return null;

  // Don't show if both permissions are granted
  if (hasMicrophone && hasSystemAudio) return null;

  const isMacOS = platform === 'macos';
  const settingsName = isMacOS ? 'System Settings' : 'Settings';

  const openSettings = async (preferencePane: 'Privacy_Microphone' | 'Privacy_ScreenCapture') => {
    if (!isMacOS) return;
    try {
      await invoke('open_system_settings', { preferencePane });
    } catch (error) {
      console.error(`Failed to open ${preferencePane} settings:`, error);
    }
  };

  const recheck = (
    <button type="button" onClick={onRecheck} disabled={isRechecking} className={LINK}>
      {isRechecking ? 'Checking…' : 'Check again'}
    </button>
  );

  return (
    <div className="flex flex-col items-center gap-1 text-center text-footnote">
      {!hasMicrophone && (
        <p role="alert" className="text-rec">
          No microphone found. Check that one is connected and that Swaraloka has microphone access in{' '}
          {settingsName}.{' '}
          {isMacOS && (
            <button type="button" onClick={() => void openSettings('Privacy_Microphone')} className={LINK}>
              Open {settingsName}
            </button>
          )}
          {hasSystemAudio && recheck}
        </p>
      )}
      {!hasSystemAudio && (
        <p className="text-muted">
          {hasMicrophone
            ? "System audio isn't available, so only the microphone is recorded."
            : "System audio isn't available either."}{' '}
          {isMacOS && (
            <button type="button" onClick={() => void openSettings('Privacy_ScreenCapture')} className={LINK}>
              Allow System Audio Recording
            </button>
          )}
          {recheck}
        </p>
      )}
    </div>
  );
}
