import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Switch } from '@/components/ui/switch';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SettingsRow, SettingsSection } from '@/components/molecules/settings-section';
import {
  FIND_AFTER_RECORDING_KEY,
  FIND_AFTER_RECORDING_STORE,
  megabytes,
  type Person,
  type SpeakerModelStatus,
} from '@/lib/speakers';

/** Settings › Transcription › Speakers: the voice model, finding speakers after recordings, and people. */
export function SpeakerSettings() {
  const [status, setStatus] = useState<SpeakerModelStatus | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [findAfter, setFindAfter] = useState(true);
  const [people, setPeople] = useState<Person[]>([]);
  const [confirmDeleteModel, setConfirmDeleteModel] = useState(false);
  const [forget, setForget] = useState<Person | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [s, p] = await Promise.all([
        invoke<SpeakerModelStatus>('speakers_model_status'),
        invoke<Person[]>('api_list_people'),
      ]);
      setStatus(s);
      setPeople(p);
      if (s.downloading) setProgress((current) => current ?? 0);
    } catch (error) {
      console.error('Failed to load speaker settings:', error);
    }
  }, []);

  useEffect(() => {
    void refresh();
    import('@tauri-apps/plugin-store')
      .then(({ Store }) => Store.load(FIND_AFTER_RECORDING_STORE))
      .then((store) => store.get<boolean>(FIND_AFTER_RECORDING_KEY))
      .then((value) => setFindAfter(value ?? true))
      .catch(() => setFindAfter(true));
  }, [refresh]);

  // A download started before this page opened finishes without this page's own handler.
  const downloading = progress !== null;
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(async () => {
      try {
        const s = await invoke<SpeakerModelStatus>('speakers_model_status');
        if (!s.downloading) {
          setStatus(s);
          setProgress(null);
        }
      } catch {
        // Try again on the next tick.
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [downloading]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen<{ downloaded: number; total: number }>('speaker-model-progress', (event) => {
      const { downloaded, total } = event.payload;
      setProgress(total > 0 ? (downloaded / total) * 100 : 0);
    })
      .then((fn) => (disposed ? fn() : (unlisten = fn)))
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const download = async () => {
    setProgress(0);
    try {
      await invoke('speakers_download_model');
      toast.success('Speaker recognition is ready.');
    } catch (error) {
      toast.error("Couldn't download the voice model.", { description: String(error) });
    } finally {
      setProgress(null);
      void refresh();
    }
  };

  const deleteModel = async () => {
    try {
      await invoke('speakers_delete_model');
    } catch (error) {
      toast.error("Couldn't delete the voice model.", { description: String(error) });
    } finally {
      setConfirmDeleteModel(false);
      void refresh();
    }
  };

  const changeFindAfter = async (enabled: boolean) => {
    setFindAfter(enabled);
    try {
      const { Store } = await import('@tauri-apps/plugin-store');
      const store = await Store.load(FIND_AFTER_RECORDING_STORE);
      await store.set(FIND_AFTER_RECORDING_KEY, enabled);
      await store.save();
    } catch (error) {
      console.error('Failed to save speaker preference:', error);
    }
  };

  const rename = async (input: HTMLInputElement, person: Person) => {
    const trimmed = input.value.trim();
    if (trimmed === person.name) return;
    if (!trimmed) {
      input.value = person.name;
      return;
    }
    try {
      await invoke('api_rename_person', { id: person.id, name: trimmed });
    } catch (error) {
      input.value = person.name;
      toast.error("Couldn't rename.", { description: String(error) });
    }
    void refresh();
  };

  const forgetPerson = async () => {
    if (!forget) return;
    try {
      await invoke('api_delete_person', { id: forget.id });
    } catch (error) {
      toast.error("Couldn't remove them.", { description: String(error) });
    } finally {
      setForget(null);
      void refresh();
    }
  };

  const ready = !!status?.downloaded;
  const size = megabytes(status?.sizeBytes ?? 26_534_127);

  return (
    <>
      <SettingsSection
        title="Speakers"
        description="Tell voices apart after a meeting so you can put names to them. Runs on this computer."
      >
        <SettingsRow
          label="Voice model"
          description={
            downloading
              ? `Downloading, ${Math.round(progress ?? 0)}% of ${size}.`
              : ready
                ? `Downloaded, ${size}.`
                : `Needed to tell voices apart. ${size}.`
          }
          control={
            ready ? (
              <Button variant="secondary" size="sm" onClick={() => setConfirmDeleteModel(true)}>
                Delete
              </Button>
            ) : (
              <Button variant="secondary" size="sm" onClick={download} disabled={downloading}>
                {downloading ? 'Downloading…' : 'Download'}
              </Button>
            )
          }
        >
          {downloading ? <Progress value={progress} label="Downloading the voice model" /> : null}
        </SettingsRow>
        <SettingsRow
          label="Find speakers after each recording"
          description="Names voices you've named before, and numbers the rest."
          control={
            <Switch
              checked={findAfter}
              onCheckedChange={changeFindAfter}
              disabled={!ready}
              aria-label="Find speakers after each recording"
            />
          }
        />
      </SettingsSection>

      <SettingsSection title="People" description="Names you've given to voices. Click a name to change it.">
        {people.map((person) => (
          <SettingsRow
            key={`${person.id}:${person.name}`}
            label={
              <Input
                defaultValue={person.name}
                maxLength={60}
                aria-label={`Name for ${person.name}`}
                className="h-8 max-w-[224px]"
                onBlur={(event) => void rename(event.currentTarget, person)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                  if (event.key === 'Escape') {
                    event.currentTarget.value = person.name;
                    event.currentTarget.blur();
                  }
                }}
              />
            }
            description={personDescription(person)}
            control={
              person.id === 'me' && !person.knowsVoice ? null : (
                <Button variant="ghost" size="sm" onClick={() => setForget(person)}>
                  {person.id === 'me' ? 'Forget voice' : 'Remove'}
                </Button>
              )
            }
          />
        ))}
      </SettingsSection>

      <ConfirmDialog
        open={confirmDeleteModel}
        onOpenChange={setConfirmDeleteModel}
        title="Delete the voice model?"
        description="Names you've given stay. You'll need to download it again to find speakers."
        confirmLabel="Delete"
        tone="danger"
        onConfirm={deleteModel}
      />
      <ConfirmDialog
        open={forget !== null}
        onOpenChange={(open) => !open && setForget(null)}
        title={forget?.id === 'me' ? 'Forget your voice?' : `Remove ${forget?.name ?? ''}?`}
        description={
          forget?.id === 'me'
            ? 'Your lines keep your name. Swaraloka learns your voice again when you name a line as you.'
            : 'Their lines lose this name, and Swaraloka forgets their voice.'
        }
        confirmLabel={forget?.id === 'me' ? 'Forget' : 'Remove'}
        tone="danger"
        onConfirm={forgetPerson}
      />
    </>
  );
}

function personDescription(person: Person): string {
  const lines = person.lines === 1 ? '1 line' : `${person.lines} lines`;
  if (person.id === 'me') return person.knowsVoice ? `You. Voice known. ${lines}.` : `You. ${lines}.`;
  return person.knowsVoice ? `Voice known. ${lines}.` : lines;
}
