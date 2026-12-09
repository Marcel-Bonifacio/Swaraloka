import React, { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { SettingsGroup } from '@/components/molecules/settings-section';
import { OnboardingContainer } from '../OnboardingContainer';
import { OnboardingReady, useOnboardingFinish } from '../OnboardingFinish';
import { PermissionRow } from '../shared';
import { useOnboarding } from '@/contexts/OnboardingContext';

export function PermissionsStep() {
  const { setPermissionStatus, setPermissionsSkipped, permissions } = useOnboarding();
  const { finish } = useOnboardingFinish();
  const [isPending, setIsPending] = useState(false);
  const [isFinishing, setIsFinishing] = useState(false);
  // Presentation only: "Continue" (or "Not now") shows the done screen; its button finishes.
  const [showReady, setShowReady] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);

  // Check permissions - only logs current state, doesn't auto-authorize
  // Actual permission checks are done via explicit user actions (clicking Enable)
  const checkPermissions = useCallback(async () => {
    console.log('[PermissionsStep] Current permission states:');
    console.log(`  - Microphone: ${permissions.microphone}`);
    console.log(`  - System Audio: ${permissions.systemAudio}`);
    // Don't auto-set permissions based on device availability
    // Permissions should only be set after explicit user action via Enable button
  }, [permissions.microphone, permissions.systemAudio]);

  // Check permissions on mount
  useEffect(() => {
    checkPermissions();
  }, [checkPermissions]);

  // Request microphone permission
  const handleMicrophoneAction = async () => {
    if (permissions.microphone === 'denied') {
      // Open System Settings at the Microphone privacy pane (same pane PermissionWarning uses).
      try {
        await invoke('open_system_settings', { preferencePane: 'Privacy_Microphone' });
      } catch {
        toast.error("Couldn't open System Settings.", {
          description: 'Turn on Swaraloka in System Settings > Privacy & Security > Microphone.',
        });
      }
      return;
    }

    setIsPending(true);
    try {
      console.log('[PermissionsStep] Triggering microphone permission...');
      const granted = await invoke<boolean>('trigger_microphone_permission');
      console.log('[PermissionsStep] Microphone permission result:', granted);

      if (granted) {
        setPermissionStatus('microphone', 'authorized');
      } else {
        // Permission was denied or dialog was dismissed
        setPermissionStatus('microphone', 'denied');
      }
    } catch (err) {
      console.error('[PermissionsStep] Failed to request microphone permission:', err);
      setPermissionStatus('microphone', 'denied');
    } finally {
      setIsPending(false);
    }
  };

  // Request system audio permission
  const handleSystemAudioAction = async () => {
    if (permissions.systemAudio === 'denied') {
      // Open System Settings at the screen and system audio recording pane (same pane PermissionWarning uses).
      try {
        await invoke('open_system_settings', { preferencePane: 'Privacy_ScreenCapture' });
      } catch {
        toast.error("Couldn't open System Settings.", {
          description: 'Turn on Swaraloka in System Settings > Privacy & Security > Screen & System Audio Recording.',
        });
      }
      return;
    }

    setIsPending(true);
    try {
      console.log('[PermissionsStep] Triggering Audio Capture permission...');
      // Backend creates Core Audio tap, captures audio, and verifies it's not silence
      // Returns true if permission granted and audio verified, false if denied (silence)
      const granted = await invoke<boolean>('trigger_system_audio_permission_command');
      console.log('[PermissionsStep] System audio permission result:', granted);

      if (granted) {
        setPermissionStatus('systemAudio', 'authorized');
        console.log('[PermissionsStep] Audio Capture permission verified - audio is not silence');
      } else {
        // Permission was denied (audio is silence)
        setPermissionStatus('systemAudio', 'denied');
        console.log('[PermissionsStep] Audio Capture permission denied - audio is silence');
      }
    } catch (err) {
      console.error('[PermissionsStep] Failed to request system audio permission:', err);
      setPermissionStatus('systemAudio', 'denied');
    } finally {
      setIsPending(false);
    }
  };

  // completeOnboarding(), then window.location.reload().
  const handleFinish = async () => {
    setIsFinishing(true);
    setFinishError(null);
    try {
      await finish();
    } catch (error) {
      console.error('Failed to complete onboarding:', error);
      setFinishError("Couldn't finish setup. Try again.");
      setIsFinishing(false);
    }
  };

  const handleSkip = () => {
    setPermissionsSkipped(true);
    setShowReady(true);
  };

  const allPermissionsGranted =
    permissions.microphone === 'authorized' &&
    permissions.systemAudio === 'authorized';

  if (showReady) {
    return (
      <OnboardingReady
        onStart={handleFinish}
        starting={isFinishing}
        error={finishError}
        note={
          allPermissionsGranted
            ? undefined
            : 'Recording needs microphone and system audio access. You can allow it later in System Settings.'
        }
      />
    );
  }

  return (
    <OnboardingContainer
      title="Permissions"
      description="Swaraloka needs two permissions to record a meeting."
      step={4}
      allowStepNavigation={allPermissionsGranted}
      footer={
        <>
          <Button
            size="lg"
            className="min-w-[220px]"
            onClick={() => setShowReady(true)}
            disabled={!allPermissionsGranted}
          >
            Continue
          </Button>

          <Button variant="plain" size="sm" onClick={handleSkip}>
            Not now
          </Button>
        </>
      }
    >
      <SettingsGroup>
        <PermissionRow
          icon={null}
          title="Microphone"
          description="Your voice."
          status={permissions.microphone}
          isPending={isPending}
          onAction={handleMicrophoneAction}
        />

        <PermissionRow
          icon={null}
          title="System audio"
          description="Sound from other apps, such as the people in a call."
          status={permissions.systemAudio}
          isPending={isPending}
          onAction={handleSystemAudioAction}
        />
      </SettingsGroup>
    </OnboardingContainer>
  );
}
