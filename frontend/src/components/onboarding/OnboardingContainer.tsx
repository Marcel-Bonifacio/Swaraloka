import React, { useEffect, useId, useRef } from 'react';
import { clsx } from 'clsx';
import { useOnboarding } from '@/contexts/OnboardingContext';
import { ProgressIndicator } from './shared/ProgressIndicator';
import { isMacPlatform } from './platform';

/** Step names for the progress dots (screen readers only). Permissions exists only on macOS. */
export function getOnboardingStepLabels(isMac: boolean = isMacPlatform()): string[] {
  return isMac
    ? ['Welcome', 'Models', 'Download', 'Permissions', 'Done']
    : ['Welcome', 'Models', 'Download', 'Done'];
}

export interface OnboardingContainerProps {
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
  /** 1-based position in the progress dots (see getOnboardingStepLabels). */
  step: number;
  /** Shown above the title (for example the mark). */
  hero?: React.ReactNode;
  /** Actions under the content (one primary button, an optional text button, a quiet note). */
  footer?: React.ReactNode;
  /** `large` uses the large title (the first screen); `default` the display size. */
  titleSize?: 'large' | 'default';
  /** Let the user jump back to finished steps by clicking their dots. */
  allowStepNavigation?: boolean;
  className?: string;
}

/** Full-window onboarding frame: progress dots on top, one calm centred 480px column below. */
export function OnboardingContainer({
  title,
  description,
  children,
  step,
  hero,
  footer,
  titleSize = 'default',
  allowStepNavigation = false,
  className,
}: OnboardingContainerProps) {
  const { goToStep } = useOnboarding();
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const labels = getOnboardingStepLabels();

  // Each step mounts its own container: move focus to the new heading so screen readers
  // announce the step and keyboard users start from the top.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-bg text-text">
      <header className="flex shrink-0 justify-center pb-2 pt-6">
        <ProgressIndicator
          current={step}
          total={labels.length}
          labels={labels}
          onStepClick={allowStepNavigation ? goToStep : undefined}
        />
      </header>

      <main className="custom-scrollbar min-h-0 flex-1 overflow-y-auto">
        <div className={clsx('mx-auto flex min-h-full w-full max-w-[480px] flex-col justify-center px-6 py-12', className)}>
          <section aria-labelledby={titleId}>
            {hero && <div className="mb-6 flex justify-center text-ink">{hero}</div>}
            <div className="text-center">
              <h1
                id={titleId}
                ref={headingRef}
                tabIndex={-1}
                className={clsx(
                  'text-ink outline-none',
                  titleSize === 'large' ? 'text-largetitle' : 'text-display',
                )}
              >
                {title}
              </h1>
              {description && (
                <p className="mx-auto mt-3 max-w-[400px] text-[15px] leading-[22px] text-muted">{description}</p>
              )}
            </div>
            {children && <div className="mt-10">{children}</div>}
            {footer && <div className="mt-10 flex w-full flex-col items-center gap-3">{footer}</div>}
          </section>
        </div>
      </main>
    </div>
  );
}
