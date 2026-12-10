import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { NativeSelect } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { SettingsRow, SettingsSection } from '@/components/molecules/settings-section';
import {
  actorLabel,
  checkMessage,
  describeActivity,
  keyStoreName,
  retentionChoices,
  sweepSummary,
  type ActivityCheck,
  type ActivityEntry,
  type PrivacyState,
  type Sweep,
} from '@/lib/privacy';

const PAGE = 50;

type Retention = { deleteMeetingsAfterDays: number | null; deleteAudioAfterDays: number | null };

const parseDays = (value: string) => (value === '' ? null : Number(value));

const formatTime = (ts: string) =>
  new Date(ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Settings › Privacy: how long meetings are kept, encryption, and the activity log. */
export function PrivacySettings() {
  const [state, setState] = useState<PrivacyState | null>(null);
  const [pending, setPending] = useState<{ retention: Retention; summary: string } | null>(null);
  const [encryptAsk, setEncryptAsk] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  // Bumped after a change that adds to the activity log, so the list reloads.
  const [logVersion, setLogVersion] = useState(0);

  const load = useCallback(async () => {
    try {
      setState(await invoke<PrivacyState>('privacy_get_settings'));
    } catch (error) {
      console.error('Failed to load privacy settings:', error);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!state) return null;
  const { preferences, encryption } = state;

  const saveRetention = async (retention: Retention) => {
    setBusy(true);
    try {
      const sweep = await invoke<Sweep>('privacy_set_retention', retention);
      const summary = sweepSummary(sweep);
      if (summary) toast.success(`Deleted ${summary}.`);
      await load();
      setLogVersion((v) => v + 1);
    } catch (error) {
      toast.error(`Couldn't save: ${String(error)}`);
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  // Shows what would be deleted right away before saving a shorter time.
  const changeRetention = async (change: Partial<Retention>) => {
    if (busy) return;
    setBusy(true);
    const retention: Retention = {
      deleteMeetingsAfterDays: preferences.deleteMeetingsAfterDays,
      deleteAudioAfterDays: preferences.deleteAudioAfterDays,
      ...change,
    };
    try {
      const preview = await invoke<Sweep>('privacy_preview_retention', retention);
      const summary = sweepSummary(preview);
      if (summary) {
        setBusy(false);
        setPending({ retention, summary });
      } else {
        await saveRetention(retention);
      }
    } catch (error) {
      toast.error(`Couldn't check your meetings: ${String(error)}`);
      setBusy(false);
    }
  };

  const restartWithEncryption = async (on: boolean) => {
    setBusy(true);
    try {
      await invoke('privacy_set_encryption', { on });
      await invoke('privacy_restart');
    } catch (error) {
      toast.error(String(error));
      await load();
      setBusy(false);
      setEncryptAsk(null);
    }
  };

  // Going back to how the database already is needs no restart.
  const changeEncryption = async (on: boolean) => {
    if (on !== encryption.encrypted) {
      setEncryptAsk(on);
      return;
    }
    try {
      await invoke('privacy_set_encryption', { on });
    } catch (error) {
      toast.error(String(error));
    }
    await load();
  };

  const wantEncrypted = preferences.encryptMeetings ?? encryption.encrypted;
  const keyStore = keyStoreName(typeof navigator === 'undefined' ? '' : navigator.userAgent);
  const waitingForRestart = encryption.available && wantEncrypted !== encryption.encrypted && !encryption.error;

  return (
    <>
      <SettingsSection
        title="Keep meetings"
        description="Older meetings are deleted from this computer. Nothing is deleted without asking first."
      >
        <SettingsRow
          label="Delete meetings"
          description="The transcript, summary, notes and recording."
          htmlFor="privacy-delete-meetings"
          control={
            <NativeSelect
              id="privacy-delete-meetings"
              value={preferences.deleteMeetingsAfterDays ?? ''}
              disabled={busy}
              onChange={(e) => void changeRetention({ deleteMeetingsAfterDays: parseDays(e.target.value) })}
            >
              {retentionChoices(preferences.deleteMeetingsAfterDays).map((c) => (
                <option key={c.label} value={c.days ?? ''}>
                  {c.label}
                </option>
              ))}
            </NativeSelect>
          }
        />
        <SettingsRow
          label="Delete recordings"
          description="Only the audio. The transcript and summary stay."
          htmlFor="privacy-delete-recordings"
          control={
            <NativeSelect
              id="privacy-delete-recordings"
              value={preferences.deleteAudioAfterDays ?? ''}
              disabled={busy}
              onChange={(e) => void changeRetention({ deleteAudioAfterDays: parseDays(e.target.value) })}
            >
              {retentionChoices(preferences.deleteAudioAfterDays).map((c) => (
                <option key={c.label} value={c.days ?? ''}>
                  {c.label}
                </option>
              ))}
            </NativeSelect>
          }
        />
      </SettingsSection>

      <SettingsSection
        title="Encryption"
        description={`Encrypts the meetings database (transcripts, summaries, notes and API keys) with a key kept in ${keyStore}. Each meeting folder still holds the recording and a copy of the transcript as ordinary files: turn on FileVault on a Mac or BitLocker on Windows to protect those.`}
      >
        <SettingsRow
          label="Encrypt meetings"
          description={
            !encryption.available
              ? "This build of Swaraloka can't encrypt meetings."
              : encryption.error
                ? encryption.error
                : waitingForRestart
                  ? 'Restart Swaraloka to finish.'
                  : encryption.encrypted
                    ? 'On. Meetings are encrypted on this computer.'
                    : 'Off.'
          }
          htmlFor="privacy-encrypt"
          control={
            <div className="flex items-center gap-2">
              {waitingForRestart ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void restartWithEncryption(wantEncrypted)}
                >
                  Restart
                </Button>
              ) : null}
              <Switch
                id="privacy-encrypt"
                checked={wantEncrypted}
                disabled={!encryption.available || busy}
                onCheckedChange={(on) => void changeEncryption(on)}
              />
            </div>
          }
        />
      </SettingsSection>

      <ActivityLog version={logVersion} />

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => (open ? undefined : setPending(null))}
        title={`Delete ${pending?.summary ?? ''} now?`}
        description="Kept longer than the time you chose. You can't undo this."
        confirmLabel="Delete"
        tone="danger"
        busy={busy}
        onConfirm={() => (pending ? saveRetention(pending.retention) : undefined)}
      />

      <ConfirmDialog
        open={encryptAsk !== null}
        onOpenChange={(open) => (open ? undefined : setEncryptAsk(null))}
        title={encryptAsk ? 'Encrypt your meetings?' : 'Turn off encryption?'}
        description={
          encryptAsk
            ? `Swaraloka restarts to encrypt them. The key is kept only in ${keyStore}: if it is lost, for example by resetting your login, the meetings can't be read.`
            : 'Swaraloka restarts and stores your meetings without encryption.'
        }
        confirmLabel="Restart"
        busy={busy}
        onConfirm={() => (encryptAsk === null ? undefined : restartWithEncryption(encryptAsk))}
      />
    </>
  );
}

function ActivityLog({ version }: { version: number }) {
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [check, setCheck] = useState<ActivityCheck | null>(null);

  const loadPage = useCallback(async (before?: number) => {
    try {
      const page = await invoke<ActivityEntry[]>('privacy_list_activity', { limit: PAGE, before: before ?? null });
      setEntries((current) => (before ? [...(current ?? []), ...page] : page));
      setMore(page.length === PAGE);
    } catch (error) {
      console.error('Failed to load the activity log:', error);
      setEntries([]);
    }
  }, []);

  useEffect(() => {
    void loadPage();
  }, [loadPage, version]);

  const runCheck = async () => {
    try {
      setCheck(await invoke<ActivityCheck>('privacy_check_activity'));
    } catch (error) {
      toast.error(`Couldn't check the log: ${String(error)}`);
    }
  };

  const exportLog = async () => {
    try {
      const name = await invoke<string | null>('privacy_export_activity');
      if (name) {
        toast.success(`Saved ${name}.`);
        await loadPage();
      }
    } catch (error) {
      toast.error(`Couldn't export the log: ${String(error)}`);
    }
  };

  return (
    <SettingsSection
      title="Activity"
      description="Deletions, summaries, downloads and setting changes on this computer. It never holds what was said."
      actions={
        <>
          <Button size="sm" variant="secondary" onClick={() => void runCheck()}>
            Check
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void exportLog()}>
            Export
          </Button>
        </>
      }
    >
      {check ? (
        <SettingsRow
          label={check.intact ? 'No changes found' : 'Changed after logging'}
          description={checkMessage(check)}
        />
      ) : null}
      {entries === null ? null : entries.length === 0 ? (
        <SettingsRow label="Nothing yet" description="Entries appear here as you use Swaraloka." />
      ) : (
        <>
          {entries.map((entry) => (
            <SettingsRow
              key={entry.id}
              label={describeActivity(entry)}
              value={
                <span className="whitespace-nowrap">
                  {actorLabel(entry.actor)} · {formatTime(entry.ts)}
                </span>
              }
            />
          ))}
          {more ? (
            <SettingsRow label="Show older" onClick={() => void loadPage(entries[entries.length - 1]?.id)} />
          ) : null}
        </>
      )}
    </SettingsSection>
  );
}
