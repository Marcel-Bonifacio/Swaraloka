import { useEffect, useId, useState, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { SettingsGroup, SettingsRow } from '@/components/molecules/settings-section';
import { useTranscriptionModels } from '@/hooks/useTranscriptionModels';
import {
  MAX_TERM_LENGTH,
  MAX_WORDS,
  modelListProvider,
  parseHeardAs,
  secondPassKey,
  type SecondPass,
  type TuningSettings,
  type VocabularyWord,
} from '@/lib/tuning';

function useTuningSettings() {
  const [settings, setSettings] = useState<TuningSettings | null>(null);
  useEffect(() => {
    invoke<TuningSettings>('tuning_get_settings')
      .then(setSettings)
      .catch((error) => toast.error(`Couldn't load these settings: ${String(error)}`));
  }, []);
  return [settings, setSettings] as const;
}

export function VocabularySettings() {
  const [settings, setSettings] = useTuningSettings();
  const [term, setTerm] = useState('');
  const [heardAs, setHeardAs] = useState('');
  const [busy, setBusy] = useState(false);
  const termId = useId();
  const heardAsId = useId();

  const words = settings?.words ?? [];
  const full = words.length >= MAX_WORDS;

  const save = async (next: VocabularyWord[]) => {
    setBusy(true);
    try {
      setSettings(await invoke<TuningSettings>('tuning_set_words', { words: next }));
      return true;
    } catch (error) {
      toast.error(`Couldn't save the vocabulary: ${String(error)}`);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const clean = term.replace(/\s+/g, ' ').trim();
    if (!clean || busy || full) return;
    const existing = words.find((w) => w.term.toLowerCase() === clean.toLowerCase());
    const spellings = parseHeardAs(heardAs);
    const next = existing
      ? words.map((w) => (w === existing ? { term: clean, heardAs: [...w.heardAs, ...spellings] } : w))
      : [...words, { term: clean, heardAs: spellings }];
    if (await save(next)) {
      setTerm('');
      setHeardAs('');
    }
  };

  return (
    <SettingsGroup>
      <form onSubmit={add} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-end">
        <label htmlFor={termId} className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-small text-muted">Name or term</span>
          <Input
            id={termId}
            value={term}
            maxLength={MAX_TERM_LENGTH}
            placeholder="Kubernetes"
            onChange={(e) => setTerm(e.target.value)}
            disabled={!settings || full}
          />
        </label>
        <label htmlFor={heardAsId} className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-small text-muted">Often written as (optional)</span>
          <Input
            id={heardAsId}
            value={heardAs}
            placeholder="cooper netties, cube or neat ease"
            onChange={(e) => setHeardAs(e.target.value)}
            disabled={!settings || full}
          />
        </label>
        <Button type="submit" variant="secondary" disabled={!term.trim() || busy || !settings || full}>
          Add
        </Button>
      </form>
      {words.length === 0 ? (
        <SettingsRow description={settings ? 'No words yet.' : 'Loading…'} />
      ) : (
        words.map((word) => (
          <SettingsRow
            key={word.term}
            title={word.term}
            description={word.heardAs.length ? `Also fixes ${word.heardAs.join(', ')}` : undefined}
            control={
              <IconButton
                label={`Remove ${word.term}`}
                size="sm"
                disabled={busy}
                onClick={() => void save(words.filter((w) => w !== word))}
              >
                <X />
              </IconButton>
            }
          />
        ))
      )}
      {full ? <SettingsRow description={`That's the most the list can hold (${MAX_WORDS}).`} /> : null}
    </SettingsGroup>
  );
}

export function SecondPassSettings({
  transcriptModelConfig,
}: {
  transcriptModelConfig: { provider?: string; model?: string };
}) {
  const [settings, setSettings] = useTuningSettings();
  const { availableModels, fetchModels } = useTranscriptionModels(transcriptModelConfig);
  useEffect(() => {
    void fetchModels();
  }, [fetchModels]);
  const [busy, setBusy] = useState(false);
  const selectId = useId();

  const liveProvider = modelListProvider(transcriptModelConfig.provider);
  const choices = availableModels.filter(
    (m) => !(m.provider === liveProvider && m.name === transcriptModelConfig.model),
  );
  const keyOf = (m: { provider: string; name: string }) => secondPassKey({ provider: m.provider, model: m.name });
  const current = settings?.secondPass ?? null;
  const currentMissing = current && !choices.some((m) => keyOf(m) === secondPassKey(current));

  const change = async (key: string) => {
    const picked = choices.find((m) => keyOf(m) === key);
    const secondPass: SecondPass | null = picked ? { provider: picked.provider, model: picked.name } : null;
    setBusy(true);
    try {
      setSettings(await invoke<TuningSettings>('tuning_set_second_pass', { secondPass }));
    } catch (error) {
      toast.error(`Couldn't save the second pass: ${String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsGroup>
      <SettingsRow
        label="Transcribe again with"
        htmlFor={selectId}
        description={
          choices.length === 0 && !current ? 'Download a second model above to use this.' : 'Uses the saved recording.'
        }
        control={
          <NativeSelect
            id={selectId}
            value={current ? secondPassKey(current) : 'off'}
            onChange={(e) => void change(e.target.value)}
            // Picks up models downloaded since the page opened.
            onFocus={() => void fetchModels()}
            disabled={!settings || busy || (choices.length === 0 && !current)}
            wrapperClassName="w-56"
          >
            <option value="off">Off</option>
            {choices.map((m) => (
              <option key={keyOf(m)} value={keyOf(m)}>
                {m.displayName}
              </option>
            ))}
            {currentMissing ? (
              <option value={secondPassKey(current)} disabled>
                {current.model} (not downloaded)
              </option>
            ) : null}
          </NativeSelect>
        }
      />
    </SettingsGroup>
  );
}
