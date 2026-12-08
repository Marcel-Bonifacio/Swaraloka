import React from 'react';
import { Button } from '@/components/ui/button';
import { SettingsGroup, SettingsRow } from '@/components/molecules/settings-section';
import { OnboardingContainer } from '../OnboardingContainer';
import { useOnboarding } from '@/contexts/OnboardingContext';

const MODELS = [
  {
    title: 'Transcription model',
    note: 'Turns speech into text on this computer.',
  },
  {
    title: 'Summary model',
    note: 'Writes the summary. You can use Ollama, OpenAI or another provider in Settings instead.',
  },
];

export function SetupOverviewStep() {
  const { goNext } = useOnboarding();

  return (
    <OnboardingContainer
      title="Models"
      description="Swaraloka downloads two models once. After that it works offline."
      step={2}
      allowStepNavigation
      footer={
        <>
          <Button size="lg" className="min-w-[220px]" onClick={goNext}>
            Download
          </Button>
          <a
            href="https://github.com/Marcel-Bonifacio/swaraloka/issues"
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-sm text-footnote text-muted underline-offset-4 transition-colors duration-150 ease-out hover:text-ink hover:underline"
          >
            Report a problem
          </a>
        </>
      }
    >
      <SettingsGroup>
        {MODELS.map(({ title, note }) => (
          <SettingsRow key={title} label={title} description={note} />
        ))}
      </SettingsGroup>
    </OnboardingContainer>
  );
}
