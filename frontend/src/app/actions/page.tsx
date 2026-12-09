import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Check, ListChecks } from 'lucide-react';
import { clsx } from 'clsx';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';
import { MenuItem, MenuSeparator, MoreMenu } from '@/components/ui/menu';
import { Segmented } from '@/components/ui/segmented';
import { Spinner } from '@/components/ui/spinner';
import { formatMeetingDate } from '@/components/MeetingDetails/MeetingHeader';
import { useRouter } from '@/lib/navigation';
import {
  ACTION_LIMITS,
  actionProblem,
  groupByMeeting,
  itemDetail,
  type ActionItem,
  type ActionStatus,
} from '@/lib/action-items';

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Round tick box. Ticking an item moves it to Done. */
function Tick({ checked, label, onChange }: { checked: boolean; label: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="group -m-[3px] inline-flex size-6 shrink-0 items-center justify-center rounded-full"
    >
      {/* The button is 24px to be easy to hit; the circle drawn inside it is 18px. */}
      <span
        className={clsx(
          'inline-flex size-[18px] items-center justify-center rounded-full border transition-colors duration-150 ease-out',
          checked ? 'border-brand bg-brand text-on-brand' : 'border-muted/60 group-hover:border-ink',
        )}
      >
        {checked && <Check className="size-3" strokeWidth={3} aria-hidden="true" />}
      </span>
    </button>
  );
}

interface EditorState {
  item: ActionItem | null;
}

function ItemEditor({
  state,
  onClose,
  onSaved,
}: {
  state: EditorState | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [text, setText] = useState('');
  const [owner, setOwner] = useState('');
  const [due, setDue] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!state) return;
    setText(state.item?.text ?? '');
    setOwner(state.item?.owner ?? '');
    setDue(state.item?.due ?? '');
    setProblem(null);
  }, [state]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const found = actionProblem(text, owner, due);
    setProblem(found);
    if (found || !state) return;
    setSaving(true);
    try {
      const fields = { text: text.trim(), owner: owner.trim() || null, due: due.trim() || null };
      if (state.item) await invoke('api_edit_action_item', { id: state.item.id, ...fields });
      else await invoke('api_add_action_item', { meetingId: null, ...fields });
      onSaved();
      onClose();
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={state !== null} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{state?.item ? 'Edit action item' : 'New action item'}</DialogTitle>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={save}>
          <Field label="What needs doing" htmlFor="action-text">
            <Textarea
              id="action-text"
              rows={3}
              value={text}
              maxLength={ACTION_LIMITS.text}
              onChange={(e) => setText(e.target.value)}
              autoFocus
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Owner" htmlFor="action-owner">
              <Input
                id="action-owner"
                value={owner}
                maxLength={ACTION_LIMITS.field}
                onChange={(e) => setOwner(e.target.value)}
              />
            </Field>
            <Field label="Due" htmlFor="action-due">
              <Input
                id="action-due"
                value={due}
                maxLength={ACTION_LIMITS.field}
                placeholder="Friday"
                onChange={(e) => setDue(e.target.value)}
              />
            </Field>
          </div>
          {problem && (
            <p role="alert" className="text-footnote text-rec">
              {problem}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Action items from every meeting's summary, plus ones added by hand. */
export default function ActionsPage() {
  const router = useRouter();
  const [status, setStatus] = useState<ActionStatus>('open');
  const [items, setItems] = useState<ActionItem[] | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ActionItem | null>(null);

  // Only the latest request may fill the list: the first one reads every summary and can be slow.
  const latestLoad = useRef(0);
  const load = useCallback(async (which: ActionStatus) => {
    const request = ++latestLoad.current;
    try {
      const loaded = await invoke<ActionItem[]>('api_list_action_items', { status: which, meetingId: null });
      if (request === latestLoad.current) setItems(loaded);
    } catch (error) {
      if (request !== latestLoad.current) return;
      setItems([]);
      toast.error("Couldn't load action items.", { description: errorText(error) });
    }
  }, []);

  useEffect(() => {
    setItems(null);
    void load(status);
  }, [status, load]);

  const groups = useMemo(() => groupByMeeting(items ?? []), [items]);

  const setDone = async (item: ActionItem, done: boolean) => {
    // The item leaves this list at once; a failure puts it back.
    setItems((current) => current?.filter((i) => i.id !== item.id) ?? current);
    try {
      await invoke('api_set_action_item_done', { id: item.id, done });
    } catch (error) {
      toast.error("Couldn't update the action item.", { description: errorText(error) });
      void load(status);
    }
  };

  const remove = async () => {
    const target = deleteTarget;
    if (!target) return;
    try {
      await invoke('api_delete_action_item', { id: target.id });
      setItems((current) => current?.filter((i) => i.id !== target.id) ?? current);
    } catch (error) {
      toast.error("Couldn't delete the action item.", { description: errorText(error) });
    } finally {
      setDeleteTarget(null);
    }
  };

  return (
    <div className="custom-scrollbar h-full min-h-0 overflow-y-auto">
      <section
        aria-labelledby="actions-title"
        className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-6 py-6 lg:px-8 lg:py-8"
      >
        <div className="flex flex-wrap items-center gap-3">
          <h1 id="actions-title" className="mr-auto text-heading text-ink">
            Action items
          </h1>
          <Segmented
            aria-label="Show"
            size="sm"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'open', label: 'Open' },
              { value: 'done', label: 'Done' },
            ]}
          />
          <Button size="sm" variant="secondary" onClick={() => setEditor({ item: null })}>
            New item
          </Button>
        </div>

        {items === null ? (
          <p className="flex items-center gap-2 text-body text-muted">
            <Spinner size={12} />
            Loading…
          </p>
        ) : groups.length === 0 ? (
          <EmptyState
            icon={<ListChecks aria-hidden="true" />}
            title={status === 'open' ? 'Nothing to do' : 'Nothing done yet'}
            description={
              status === 'open'
                ? 'Action items from your meeting summaries show up here.'
                : 'Items you tick off show up here.'
            }
          />
        ) : (
          groups.map((group) => (
            <section key={group.meetingId ?? 'manual'} aria-label={group.title} className="flex flex-col gap-2">
              <div className="flex items-baseline gap-2">
                {group.meetingId ? (
                  <button
                    type="button"
                    onClick={() => router.push(`/meeting-details?id=${group.meetingId}`)}
                    className="min-w-0 truncate rounded-sm text-title text-ink underline-offset-2 hover:underline"
                  >
                    {group.title}
                  </button>
                ) : (
                  <h2 className="text-title text-ink">{group.title}</h2>
                )}
                {group.meetingId && group.date && (
                  <span className="shrink-0 text-footnote tabular-nums text-muted">
                    {formatMeetingDate(group.date)}
                  </span>
                )}
              </div>
              <ul className="grouped-list">
                {group.items.map((item) => {
                  const detail = itemDetail(item);
                  return (
                    <li key={item.id} className="flex items-start gap-3 px-4 py-3">
                      <Tick
                        checked={item.done}
                        label={item.done ? `Mark “${item.text}” as not done` : `Mark “${item.text}” as done`}
                        onChange={(next) => void setDone(item, next)}
                      />
                      <div className="min-w-0 flex-1">
                        <p
                          className={clsx('break-words text-body', item.done ? 'text-muted line-through' : 'text-ink')}
                        >
                          {item.text}
                        </p>
                        {detail && <p className="mt-0.5 text-footnote text-muted">{detail}</p>}
                      </div>
                      <MoreMenu size="sm" label={`More for “${item.text}”`}>
                        <MenuItem onSelect={() => setEditor({ item })}>Edit…</MenuItem>
                        <MenuSeparator />
                        <MenuItem destructive onSelect={() => setDeleteTarget(item)}>
                          Delete…
                        </MenuItem>
                      </MoreMenu>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </section>

      <ItemEditor state={editor} onClose={() => setEditor(null)} onSaved={() => void load(status)} />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="Delete this action item?"
        description={
          deleteTarget?.source === 'summary'
            ? "It stays in the meeting's summary. You can't undo this."
            : "You can't undo this."
        }
        confirmLabel="Delete"
        tone="danger"
        onConfirm={remove}
      />
    </div>
  );
}
