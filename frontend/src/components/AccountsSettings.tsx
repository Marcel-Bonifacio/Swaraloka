import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { SettingsRow, SettingsSection } from '@/components/molecules/settings-section';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Spinner } from '@/components/ui/spinner';
import {
  PROVIDER_LABELS,
  getTitleFromCalendar,
  setTitleFromCalendar,
  type AccountStatus,
  type Provider,
} from '@/lib/accounts';

const WHAT_IT_DOES: Record<Provider, string> = {
  google: 'Shows Google Calendar events and sends meetings to Google Docs and Google Sheets.',
  microsoft: 'Shows Outlook calendar events. Work, school and personal accounts. Calendar only: no access to mail.',
};

const SETUP: Record<Provider, { hint: string; secret: boolean }> = {
  google: {
    hint: 'In Google Cloud Console, create an OAuth client of type "Desktop app" and turn on the Calendar, Drive and Sheets APIs.',
    secret: true,
  },
  microsoft: {
    hint: 'In Microsoft Entra, register an app for "any organizational directory and personal Microsoft accounts" with the "Mobile and desktop" redirect http://localhost.',
    secret: false,
  },
};

function errorText(error: unknown): string {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : 'Something went wrong.';
}

function AccountCard({ status, onChange }: { status: AccountStatus; onChange: (s: AccountStatus) => void }) {
  const provider = status.provider;
  const label = PROVIDER_LABELS[provider];
  const [busy, setBusy] = useState<'connect' | 'disconnect' | 'save' | null>(null);
  const [showSetup, setShowSetup] = useState(!status.has_client);
  const [clientId, setClientId] = useState(status.client_id ?? '');
  const [secret, setSecret] = useState('');
  const [setupError, setSetupError] = useState<string | null>(null);

  const connect = async () => {
    setBusy('connect');
    try {
      onChange(await invoke<AccountStatus>('api_accounts_connect', { provider }));
      toast.success(`${label} account connected`);
    } catch (error) {
      toast.error(`Couldn't connect ${label}`, { description: errorText(error) });
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy('disconnect');
    try {
      onChange(await invoke<AccountStatus>('api_accounts_disconnect', { provider }));
    } catch (error) {
      toast.error(`Couldn't disconnect ${label}`, { description: errorText(error) });
    } finally {
      setBusy(null);
    }
  };

  const saveSetup = async () => {
    setBusy('save');
    setSetupError(null);
    try {
      const next = await invoke<AccountStatus>('api_accounts_set_client', {
        provider,
        clientId,
        // Blank means unchanged: the saved secret stays for the same client ID.
        clientSecret: SETUP[provider].secret && secret.trim() ? secret : null,
      });
      onChange(next);
      setSecret('');
      if (next.has_client) setShowSetup(false);
    } catch (error) {
      setSetupError(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsSection
      title={label}
      description={WHAT_IT_DOES[provider]}
      actions={
        status.connected ? (
          <Button variant="secondary" size="sm" onClick={disconnect} disabled={busy !== null}>
            {busy === 'disconnect' ? <Spinner /> : null}
            Disconnect
          </Button>
        ) : busy === 'connect' ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void invoke('api_accounts_cancel_connect', { provider })}
          >
            <Spinner />
            Cancel
          </Button>
        ) : (
          <Button size="sm" onClick={connect} disabled={!status.has_client || busy !== null}>
            Connect
          </Button>
        )
      }
    >
      <SettingsRow
        label={
          status.connected ? 'Connected' : busy === 'connect' ? 'Finish signing in in your browser' : 'Not connected'
        }
        description={
          status.connected
            ? (status.email ?? undefined)
            : status.has_client
              ? 'Sign-in opens in your browser.'
              : `Add your ${label} app registration below to connect.`
        }
      />
      <SettingsRow
        label="App registration"
        description={status.custom_client ? 'Your own' : status.has_client ? 'Built in' : 'None'}
        control={
          <Button variant="ghost" size="sm" aria-expanded={showSetup} onClick={() => setShowSetup((v) => !v)}>
            {showSetup ? 'Hide' : status.has_client ? 'Change' : 'Set up'}
          </Button>
        }
      >
        {showSetup ? (
          <div className="mt-3 space-y-3">
            <p className="text-small text-muted">{SETUP[provider].hint}</p>
            <Field label="Client ID" htmlFor={`${provider}-client-id`} error={setupError ?? undefined}>
              <Input
                id={`${provider}-client-id`}
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                maxLength={200}
              />
            </Field>
            {SETUP[provider].secret ? (
              <Field
                label="Client secret"
                htmlFor={`${provider}-client-secret`}
                hint="Google gives desktop apps a secret too. It is kept in your system's password store."
              >
                <Input
                  id={`${provider}-client-secret`}
                  type="password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  autoComplete="off"
                  maxLength={200}
                  placeholder={status.custom_client ? 'Unchanged' : undefined}
                />
              </Field>
            ) : null}
            <div className="flex gap-2">
              <Button size="sm" onClick={saveSetup} disabled={busy !== null}>
                Save
              </Button>
              {status.custom_client ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => {
                    setClientId('');
                    setSecret('');
                    void invoke<AccountStatus>('api_accounts_set_client', {
                      provider,
                      clientId: '',
                      clientSecret: null,
                    })
                      .then(onChange)
                      .catch((error) => setSetupError(errorText(error)));
                  }}
                >
                  Remove
                </Button>
              ) : null}
            </div>
            {status.connected ? (
              <p className="text-small text-muted">Changing the registration disconnects this account.</p>
            ) : null}
          </div>
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}

export function AccountsSettings() {
  const [accounts, setAccounts] = useState<AccountStatus[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [titleFromCalendar, setTitleFromCalendarState] = useState(getTitleFromCalendar);

  const load = useCallback(async () => {
    try {
      setAccounts(await invoke<AccountStatus[]>('api_accounts_status'));
      setLoadError(null);
    } catch (error) {
      setLoadError(errorText(error));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const update = (next: AccountStatus) =>
    setAccounts((list) => list?.map((a) => (a.provider === next.provider ? next : a)) ?? [next]);

  return (
    <div className="space-y-8">
      <p className="text-small text-muted">
        Optional. Swaraloka only talks to Google or Microsoft after you connect an account here, and only to read your
        calendar or to create a Google document when you ask. Sign-in tokens stay in your system&apos;s password store.
      </p>
      {loadError ? (
        <p role="alert" className="text-small text-rec">
          {loadError}
        </p>
      ) : null}
      {accounts === null && !loadError ? <Spinner /> : null}
      {accounts?.map((status) => (
        <AccountCard key={status.provider} status={status} onChange={update} />
      ))}
      <SettingsSection title="Calendar">
        <SettingsRow
          label="Name recordings after the current event"
          description="When you start recording without typing a title, use the name of the event going on in a connected calendar."
          htmlFor="title-from-calendar"
          control={
            <Switch
              id="title-from-calendar"
              checked={titleFromCalendar}
              onCheckedChange={(on) => {
                setTitleFromCalendar(on);
                setTitleFromCalendarState(on);
              }}
            />
          }
        />
      </SettingsSection>
    </div>
  );
}
