import { useEffect, useRef, type ComponentType } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Captions, FileText, HardDrive, Info, Link2, Lock, Mic, Settings as SettingsIcon, Webhook } from 'lucide-react';
import { clsx } from 'clsx';
import { Link, useSearchParams } from '@/lib/navigation';
import { TranscriptSettings } from '@/components/TranscriptSettings';
import { SecondPassSettings, VocabularySettings } from '@/components/TuningSettings';
import { RecordingSettings } from '@/components/RecordingSettings';
import { NotificationPreferences, StorageLocationsSettings } from '@/components/PreferenceSettings';
import { SummaryModelSettings } from '@/components/SummaryModelSettings';
import { BetaSettings } from '@/components/BetaSettings';
import { MemorySettings } from '@/components/MemorySettings';
import { TemplateSettings } from '@/components/TemplateSettings';
import { PrivacySettings } from '@/components/PrivacySettings';
import { LanguageSelection } from '@/components/LanguageSelection';
import { SpeakerSettings } from '@/components/SpeakerSettings';
import { About } from '@/components/About';
import { WebhookSettings } from '@/components/WebhookSettings';
import { AccountsSettings } from '@/components/AccountsSettings';
import { SettingsSection } from '@/components/molecules/settings-section';
import { useConfig } from '@/contexts/ConfigContext';
import { useRecordingState } from '@/contexts/RecordingStateContext';

export type SettingsTabId =
  | 'general'
  | 'recording'
  | 'transcription'
  | 'summary'
  | 'accounts'
  | 'storage'
  | 'privacy'
  | 'integrations'
  | 'about';

const TABS: { id: SettingsTabId; label: string; icon: ComponentType<{ className?: string }> }[] = [
  { id: 'general', label: 'General', icon: SettingsIcon },
  { id: 'recording', label: 'Recording', icon: Mic },
  { id: 'transcription', label: 'Transcription', icon: Captions },
  { id: 'summary', label: 'Summary', icon: FileText },
  { id: 'accounts', label: 'Accounts', icon: Link2 },
  { id: 'storage', label: 'Storage', icon: HardDrive },
  { id: 'privacy', label: 'Privacy', icon: Lock },
  { id: 'integrations', label: 'Integrations', icon: Webhook },
  { id: 'about', label: 'About', icon: Info },
];

// Tab ids used by earlier versions of the settings page, still accepted in ?tab= links.
const TAB_ALIASES: Record<string, SettingsTabId> = {
  recordings: 'recording',
  transcriptionmodels: 'transcription',
  summarymodels: 'summary',
  beta: 'general',
  feedback: 'about',
};

export function resolveSettingsTab(value: string | null | undefined): SettingsTabId {
  const key = (value ?? '').trim().toLowerCase();
  if (TABS.some((tab) => tab.id === key)) return key as SettingsTabId;
  return TAB_ALIASES[key] ?? 'general';
}

const tabHref = (id: SettingsTabId) => (id === 'general' ? '/settings' : `/settings?tab=${id}`);

function TranscriptionTab() {
  const { transcriptModelConfig, setTranscriptModelConfig, selectedLanguage, setSelectedLanguage } = useConfig();
  const { isRecording } = useRecordingState();
  return (
    <div className="flex flex-col gap-8">
      <SettingsSection title="Model" description="Transcription runs on this computer." card={false}>
        <TranscriptSettings
          transcriptModelConfig={transcriptModelConfig}
          setTranscriptModelConfig={setTranscriptModelConfig}
        />
      </SettingsSection>
      <SettingsSection title="Language" description="The language spoken in your meetings.">
        <LanguageSelection
          selectedLanguage={selectedLanguage}
          onLanguageChange={setSelectedLanguage}
          disabled={isRecording}
          provider={transcriptModelConfig.provider}
        />
      </SettingsSection>
      <SettingsSection
        title="Vocabulary"
        description="Names and terms from your meetings, spelled the way you write them. Transcripts use these spellings."
        card={false}
      >
        <VocabularySettings />
      </SettingsSection>
      <SettingsSection
        title="Second pass"
        description="After a meeting is saved, transcribe its recording again with a slower, more accurate model. The summary waits for it. Starting a new recording stops it."
        card={false}
      >
        <SecondPassSettings transcriptModelConfig={transcriptModelConfig} />
      </SettingsSection>
      <SpeakerSettings />
    </div>
  );
}

export default function SettingsPage() {
  const searchParams = useSearchParams();
  const activeTab = resolveSettingsTab(searchParams.get('tab'));
  const { setTranscriptModelConfig } = useConfig();

  // Load the saved transcript configuration on mount.
  useEffect(() => {
    const loadTranscriptConfig = async () => {
      try {
        const config = (await invoke('api_get_transcript_config')) as any;
        if (config) {
          setTranscriptModelConfig({
            provider: config.provider || 'localWhisper',
            model: config.model || 'large-v3',
            apiKey: config.apiKey || null,
          });
        }
      } catch (error) {
        console.error('Failed to load transcript config:', error);
      }
    };
    loadTranscriptConfig();
  }, [setTranscriptModelConfig]);

  const tab = TABS.find((t) => t.id === activeTab)!;

  // In narrow windows the section list is a horizontal strip: keep the current section visible.
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    navRef.current
      ?.querySelector<HTMLElement>('[aria-current="page"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeTab]);

  // The pane scrolls back to the top when the section changes.
  const paneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    paneRef.current?.scrollTo?.({ top: 0 });
  }, [activeTab]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-bg md:flex-row">
      {/* The section lives in the URL (?tab=<id>) so it can be linked to. Switching replaces the
          history entry, so Back still leaves Settings in one step. */}
      <nav
        ref={navRef}
        aria-label="Settings sections"
        className={clsx(
          // The app sidebar already sits on the grey canvas, so this nav stays on the white panel
          // and is set apart by a hairline, which keeps the panel as one surface.
          'shrink-0 bg-bg',
          'overflow-x-auto border-b border-border px-3 py-2',
          'md:w-[200px] md:overflow-y-auto md:overflow-x-hidden md:border-b-0 md:border-r md:px-2.5 md:py-5',
        )}
      >
        <h1 className="sr-only px-2.5 text-footnote font-semibold text-muted md:not-sr-only md:mb-2 md:block">
          Settings
        </h1>
        <ul className="flex gap-0.5 md:flex-col">
          {TABS.map((item) => {
            const Icon = item.icon;
            const active = item.id === activeTab;
            return (
              <li key={item.id}>
                <Link
                  href={tabHref(item.id)}
                  replace
                  aria-current={active ? 'page' : undefined}
                  className={clsx(
                    'flex h-8 items-center gap-2.5 whitespace-nowrap rounded-control px-2.5 text-body text-ink',
                    'transition-colors duration-150 ease-out',
                    active ? 'bg-subtle font-medium' : 'hover:bg-fill',
                  )}
                >
                  <Icon className="size-4 shrink-0 text-ink" aria-hidden="true" />
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div ref={paneRef} className="custom-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto">
        <section
          aria-labelledby="settings-section-title"
          className="mx-auto flex w-full max-w-[720px] flex-col gap-8 px-6 py-6 lg:px-8 lg:py-8"
        >
          <h2 id="settings-section-title" className="text-heading text-ink">
            {tab.label}
          </h2>

          {activeTab === 'general' && (
            <>
              <MemorySettings />
              <NotificationPreferences />
              <BetaSettings />
            </>
          )}
          {activeTab === 'recording' && <RecordingSettings />}
          {activeTab === 'transcription' && <TranscriptionTab />}
          {activeTab === 'summary' && (
            <>
              <SummaryModelSettings />
              <TemplateSettings />
            </>
          )}
          {activeTab === 'accounts' && <AccountsSettings />}
          {activeTab === 'storage' && <StorageLocationsSettings />}
          {activeTab === 'privacy' && <PrivacySettings />}
          {activeTab === 'integrations' && <WebhookSettings />}
          {activeTab === 'about' && <About />}
        </section>
      </div>
    </div>
  );
}
