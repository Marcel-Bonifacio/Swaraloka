import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { MenuItem, MenuSeparator, MoreMenu } from '@/components/ui/menu';
import { Switch } from '@/components/ui/switch';
import { SettingsRow, SettingsSection } from '@/components/molecules/settings-section';
import {
  MAX_WEBHOOKS,
  displayUrl,
  lastDeliveryText,
  webhookUrlProblem,
  type NewWebhook,
  type Webhook,
} from '@/lib/webhooks';

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function copyText(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error("Couldn't copy.");
  }
}

function AddDialog({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: (created: NewWebhook) => void;
}) {
  const switchId = useId();
  const [url, setUrl] = useState('');
  const [includeSummary, setIncludeSummary] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setUrl('');
    setIncludeSummary(false);
    setProblem(null);
  }, [open]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const found = webhookUrlProblem(url);
    setProblem(found);
    if (found) return;
    setSaving(true);
    try {
      onAdded(await invoke<NewWebhook>('api_add_webhook', { url: url.trim(), includeSummary }));
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent className="max-w-[480px]">
        <DialogHeader>
          <DialogTitle>New webhook</DialogTitle>
          <DialogDescription>
            Swaraloka sends a short message to this address each time a summary is ready.
          </DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={save}>
          <Field label="Address" htmlFor="webhook-url" error={problem ?? undefined}>
            <Input
              id="webhook-url"
              type="url"
              value={url}
              placeholder="https://"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setUrl(e.target.value)}
              autoFocus
            />
          </Field>
          <div className="grouped-list">
            <SettingsRow
              htmlFor={switchId}
              title="Include the summary"
              description="Off: only the meeting's id, title and date are sent. On: the summary text leaves this computer."
              control={<Switch id={switchId} checked={includeSummary} onCheckedChange={setIncludeSummary} />}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              Add
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Settings > Integrations > Webhooks. */
export function WebhookSettings() {
  const [hooks, setHooks] = useState<Webhook[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState<NewWebhook | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Webhook | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setHooks(await invoke<Webhook[]>('api_list_webhooks'));
    } catch (error) {
      setHooks([]);
      toast.error("Couldn't load webhooks.", { description: errorText(error) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const update = async (hook: Webhook, change: Partial<Pick<Webhook, 'enabled' | 'include_summary'>>) => {
    const next = { ...hook, ...change };
    setHooks((current) => current?.map((h) => (h.id === hook.id ? next : h)) ?? current);
    try {
      await invoke('api_update_webhook', { id: hook.id, enabled: next.enabled, includeSummary: next.include_summary });
    } catch (error) {
      toast.error("Couldn't save the webhook.", { description: errorText(error) });
      void load();
    }
  };

  const test = async (hook: Webhook) => {
    setTesting(hook.id);
    try {
      await invoke<number>('api_test_webhook', { id: hook.id });
      toast.success('Test delivered.');
    } catch (error) {
      toast.error('The test was not delivered.', { description: errorText(error) });
    } finally {
      setTesting(null);
      void load();
    }
  };

  const copySecret = async (hook: Webhook) => {
    try {
      await copyText(await invoke<string>('api_get_webhook_secret', { id: hook.id }), 'Secret copied.');
    } catch (error) {
      toast.error("Couldn't copy the secret.", { description: errorText(error) });
    }
  };

  const remove = async () => {
    const target = deleteTarget;
    if (!target) return;
    try {
      await invoke('api_delete_webhook', { id: target.id });
      setHooks((current) => current?.filter((h) => h.id !== target.id) ?? current);
    } catch (error) {
      toast.error("Couldn't delete the webhook.", { description: errorText(error) });
    } finally {
      setDeleteTarget(null);
    }
  };

  const full = (hooks?.length ?? 0) >= MAX_WEBHOOKS;

  return (
    <>
      <SettingsSection
        title="Webhooks"
        description="Tell another tool when a summary is ready. Nothing is sent until you add an address here."
        actions={
          <Button size="sm" variant="secondary" onClick={() => setAdding(true)} disabled={hooks === null || full}>
            Add webhook
          </Button>
        }
      >
        {hooks !== null && hooks.length === 0 && (
          <SettingsRow title="No webhooks" description="Swaraloka is not sending anything." />
        )}
        {hooks?.map((hook) => {
          const last = lastDeliveryText(hook.last_status);
          return (
            <SettingsRow
              key={hook.id}
              title={<span className="break-all">{displayUrl(hook.url)}</span>}
              description={[hook.include_summary ? 'Sends the summary' : 'Sends title and date only', last]
                .filter(Boolean)
                .join(' · ')}
              control={
                <div className="flex items-center gap-2">
                  <Switch
                    aria-label={`Send to ${displayUrl(hook.url)}`}
                    checked={hook.enabled}
                    onCheckedChange={(enabled) => void update(hook, { enabled })}
                  />
                  <MoreMenu size="sm" label={`More for ${displayUrl(hook.url)}`}>
                    <MenuItem disabled={testing !== null} onSelect={() => void test(hook)}>
                      Send test
                    </MenuItem>
                    <MenuItem onSelect={() => void copySecret(hook)}>Copy secret</MenuItem>
                    <MenuItem onSelect={() => void update(hook, { include_summary: !hook.include_summary })}>
                      {hook.include_summary ? 'Stop sending the summary' : 'Include the summary'}
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem destructive onSelect={() => setDeleteTarget(hook)}>
                      Delete…
                    </MenuItem>
                  </MoreMenu>
                </div>
              }
            />
          );
        })}
      </SettingsSection>

      <AddDialog
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={(result) => {
          setAdding(false);
          setCreated(result);
          void load();
        }}
      />

      <Dialog open={created !== null} onOpenChange={(open) => !open && setCreated(null)}>
        <DialogContent className="max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Webhook added</DialogTitle>
            <DialogDescription>
              Each delivery is signed with this secret. Give it to the receiving tool so it can check that a delivery
              came from Swaraloka. You can copy it again later from the webhook's menu.
            </DialogDescription>
          </DialogHeader>
          <code className="block select-all break-all rounded-control bg-fill px-3 py-2 font-mono text-footnote text-ink">
            {created?.secret}
          </code>
          <DialogFooter>
            <Button variant="secondary" onClick={() => created && void copyText(created.secret, 'Secret copied.')}>
              Copy secret
            </Button>
            <Button onClick={() => setCreated(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="Delete this webhook?"
        description="Swaraloka stops sending to this address. You can't undo this."
        confirmLabel="Delete"
        tone="danger"
        onConfirm={remove}
      />
    </>
  );
}
