import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useOnboarding } from '@/contexts/OnboardingContext';
import { Mark } from '@/components/brand/Mark';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { OnboardingContainer, getOnboardingStepLabels } from './OnboardingContainer';

interface FinishOptions {
  /** Wait this long (ms) after completing before reloading. */
  delayMs?: number;
}

interface OnboardingFinishValue {
  /** True while `complete_onboarding` runs and the window is about to reload. */
  finishing: boolean;
  /**
   * Calls `completeOnboarding()`, optionally waits, then reloads the window so the app shell
   * appears. On failure the "Ready" screen is hidden again and the error is rethrown, so the
   * calling step can show its own message.
   */
  finish: (options?: FinishOptions) => Promise<void>;
}

const OnboardingFinishContext = createContext<OnboardingFinishValue | null>(null);

export function OnboardingFinishProvider({ children }: { children: React.ReactNode }) {
  const { completeOnboarding } = useOnboarding();
  const [finishing, setFinishing] = useState(false);

  const finish = useCallback(
    async ({ delayMs = 0 }: FinishOptions = {}) => {
      setFinishing(true);
      try {
        await completeOnboarding();
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        window.location.reload();
      } catch (error) {
        setFinishing(false);
        throw error;
      }
    },
    [completeOnboarding],
  );

  const value = useMemo(() => ({ finishing, finish }), [finishing, finish]);
  return <OnboardingFinishContext.Provider value={value}>{children}</OnboardingFinishContext.Provider>;
}

/**
 * Finish onboarding from a step. Outside the provider (for example a step rendered on its own)
 * it falls back to the plain `completeOnboarding()` + reload sequence.
 */
export function useOnboardingFinish(): OnboardingFinishValue {
  const ctx = useContext(OnboardingFinishContext);
  const { completeOnboarding } = useOnboarding();
  return useMemo(
    () =>
      ctx ?? {
        finishing: false,
        finish: async ({ delayMs = 0 }: FinishOptions = {}) => {
          await completeOnboarding();
          if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
          window.location.reload();
        },
      },
    [ctx, completeOnboarding],
  );
}

export interface OnboardingReadyProps {
  /** Finishes onboarding (the steps pass their own finish handler). */
  onStart: () => void;
  /** True while onboarding completes and the window reloads. */
  starting?: boolean;
  /** One quiet line under the title. */
  note?: React.ReactNode;
  /** Shown as a red line under the button when finishing failed. */
  error?: string | null;
}

/** The last screen: "You're ready." and one button that opens the app on the recorder. */
export function OnboardingReady({ onStart, starting = false, note, error }: OnboardingReadyProps) {
  const labels = getOnboardingStepLabels();
  return (
    <OnboardingContainer
      step={labels.length}
      title="You're ready."
      description={note ?? 'Your recordings stay on this computer.'}
      hero={<Mark size={64} />}
      footer={
        <>
          <Button
            size="lg"
            className="min-w-[220px]"
            onClick={onStart}
            disabled={starting}
            aria-busy={starting || undefined}
          >
            {starting && <Spinner size={14} className="text-current" />}
            Start recording
          </Button>
          {error && (
            <p role="alert" className="text-center text-footnote text-rec">
              {error}
            </p>
          )}
        </>
      }
    />
  );
}
