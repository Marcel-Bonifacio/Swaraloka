import React from 'react';
import { useOnboarding } from '@/contexts/OnboardingContext';
import { OnboardingFinishProvider, OnboardingReady, useOnboardingFinish } from './OnboardingFinish';
import { isMacPlatform } from './platform';
import { WelcomeStep, PermissionsStep, DownloadProgressStep, SetupOverviewStep } from './steps';

interface OnboardingFlowProps {
  /**
   * Kept for the App contract. Onboarding finishes inside the steps
   * (`completeOnboarding()` followed by `window.location.reload()`), not through this callback.
   */
  onComplete: () => void;
}

// Onboarding steps (from OnboardingContext.currentStep):
// 1 Welcome, 2 Setup Overview, 3 Download Progress (Parakeet + summary model),
// 4 Permissions (macOS only). The last step shows the "You're ready." screen (OnboardingReady)
// before finishing; on other platforms that is step 3.
export function OnboardingFlow(_props: OnboardingFlowProps) {
  return (
    <OnboardingFinishProvider>
      <OnboardingSteps />
    </OnboardingFinishProvider>
  );
}

function OnboardingSteps() {
  const { currentStep } = useOnboarding();
  const { finishing } = useOnboardingFinish();
  const isMac = isMacPlatform();

  let step: React.ReactNode = null;
  if (currentStep === 1) step = <WelcomeStep />;
  else if (currentStep === 2) step = <SetupOverviewStep />;
  else if (currentStep === 3) step = <DownloadProgressStep />;
  else if (currentStep === 4) {
    // Permissions is macOS only. Elsewhere step 4 is never reached through the UI;
    // if a saved status points there, show the download step (which finishes setup) instead of a blank window.
    step = isMac ? <PermissionsStep /> : <DownloadProgressStep />;
  }

  return (
    <div className="onboarding-flow">
      {/* The step stays mounted while finishing so its state survives if completion fails. */}
      <div hidden={finishing}>{step}</div>
      {finishing && <ReadyScreen />}
    </div>
  );
}

/** Shown while onboarding completes and the window reloads: the done screen with a busy button. */
function ReadyScreen() {
  return <OnboardingReady starting onStart={() => {}} />;
}
