import React from 'react';
import { Button } from '@/components/ui/button';
import { Mark } from '@/components/brand/Mark';
import { OnboardingContainer } from '../OnboardingContainer';
import { useOnboarding } from '@/contexts/OnboardingContext';

export function WelcomeStep() {
  const { goNext } = useOnboarding();

  return (
    <OnboardingContainer
      title="Swaraloka"
      titleSize="large"
      description="Record meetings. Get transcripts and summaries. Everything stays on your computer."
      step={1}
      hero={<Mark size={64} />}
      footer={
        <Button size="lg" className="min-w-[220px]" onClick={goNext}>
          Continue
        </Button>
      }
    />
  );
}
