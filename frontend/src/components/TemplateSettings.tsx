import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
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
import { IconButton } from '@/components/ui/icon-button';
import { Input, Textarea } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { SettingsRow, SettingsSection } from '@/components/molecules/settings-section';
import {
  SECTION_FORMAT_LABELS,
  TEMPLATE_LIMITS,
  draftFromTemplate,
  draftProblem,
  emptySection,
  moveItem,
  newTemplateDraft,
  templateFromDraft,
  type EditableTemplate,
  type SectionFormat,
  type TemplateDraft,
  type TemplateInfo,
  type TemplateSection,
} from '@/lib/summary-templates';

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Summary templates, in Settings > Summary: open one to edit it, or make a new one. */
export function TemplateSettings() {
  const [templates, setTemplates] = useState<TemplateInfo[] | null>(null);
  // null: editor closed. id null: a new template.
  const [editing, setEditing] = useState<{ id: string | null; template: EditableTemplate | null } | null>(null);

  const load = useCallback(async () => {
    try {
      setTemplates(await invoke<TemplateInfo[]>('api_list_templates'));
    } catch (error) {
      console.error('Failed to load templates:', error);
      setTemplates([]);
      toast.error("Couldn't load the templates.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const open = async (id: string) => {
    try {
      setEditing({ id, template: await invoke<EditableTemplate>('api_get_template', { templateId: id }) });
    } catch (error) {
      toast.error("Couldn't open the template.", { description: errorText(error) });
    }
  };

  return (
    <>
      <SettingsSection
        title="Templates"
        description="The sections a summary is written in. You choose a template when you create a summary."
        actions={
          <Button size="sm" variant="secondary" onClick={() => setEditing({ id: null, template: null })}>
            New template
          </Button>
        }
      >
        {templates === null ? (
          <SettingsRow
            label={
              <span className="flex items-center gap-2 text-muted">
                <Spinner size={12} />
                Loading…
              </span>
            }
          />
        ) : (
          templates.map((t) => (
            <SettingsRow
              key={t.id}
              label={t.name}
              description={t.description}
              value={t.custom && t.builtin ? 'Edited' : undefined}
              onClick={() => void open(t.id)}
            />
          ))
        )}
      </SettingsSection>
      <TemplateEditor
        editing={editing}
        onClose={() => setEditing(null)}
        onChanged={() => {
          setEditing(null);
          void load();
        }}
      />
    </>
  );
}

function TemplateEditor({
  editing,
  onClose,
  onChanged,
}: {
  editing: { id: string | null; template: EditableTemplate | null } | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [draft, setDraft] = useState<TemplateDraft>(newTemplateDraft);
  const [showProblem, setShowProblem] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    if (!editing) return;
    setDraft(editing.template ? draftFromTemplate(editing.template) : newTemplateDraft());
    setShowProblem(false);
  }, [editing]);

  const template = editing?.template ?? null;
  const problem = draftProblem(draft);
  // A template the user made can be deleted; an edited built-in one can be restored.
  const removeKind = template?.custom ? (template.builtin ? 'restore' : 'delete') : null;

  const setSection = (index: number, change: Partial<TemplateSection>) =>
    setDraft((d) => ({ ...d, sections: d.sections.map((s, i) => (i === index ? { ...s, ...change } : s)) }));

  const save = async () => {
    if (problem) {
      setShowProblem(true);
      return;
    }
    setSaving(true);
    try {
      await invoke<TemplateInfo>('api_save_template', {
        templateId: editing?.id ?? null,
        template: templateFromDraft(draft),
      });
      onChanged();
    } catch (error) {
      toast.error("Couldn't save the template.", { description: errorText(error) });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!editing?.id) return;
    setRemoving(true);
    try {
      await invoke('api_delete_template', { templateId: editing.id });
      setConfirmRemove(false);
      onChanged();
    } catch (error) {
      toast.error(removeKind === 'restore' ? "Couldn't restore the template." : "Couldn't delete the template.", {
        description: errorText(error),
      });
    } finally {
      setRemoving(false);
    }
  };

  const busy = saving || removing;

  return (
    <>
      <Dialog
        open={editing !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !busy) onClose();
        }}
      >
        <DialogContent className="max-w-[600px]" showCloseButton={false}>
          <form
            className="flex max-h-[calc(100vh-6rem)] flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <DialogHeader>
              <DialogTitle>{editing?.id ? 'Edit template' : 'New template'}</DialogTitle>
              {template?.builtin && !template.custom ? (
                <DialogDescription>Your changes replace the original. You can restore it later.</DialogDescription>
              ) : null}
            </DialogHeader>

            <div className="custom-scrollbar -mx-1 flex min-h-0 flex-col gap-4 overflow-y-auto px-1">
              <Field label="Name">
                <Input
                  value={draft.name}
                  maxLength={TEMPLATE_LIMITS.name}
                  onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                  placeholder="Client call"
                  autoFocus
                />
              </Field>
              <Field label="Description">
                <Input
                  value={draft.description}
                  maxLength={TEMPLATE_LIMITS.description}
                  onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                  placeholder="Needs, objections and next steps"
                />
              </Field>

              <div className="flex flex-col gap-3">
                <h3 className="text-footnote font-semibold text-ink">Sections</h3>
                {draft.sections.map((section, index) => (
                  <SectionEditor
                    key={index}
                    index={index}
                    count={draft.sections.length}
                    section={section}
                    onChange={(change) => setSection(index, change)}
                    onMove={(to) => setDraft((d) => ({ ...d, sections: moveItem(d.sections, index, to) }))}
                    onRemove={() => setDraft((d) => ({ ...d, sections: d.sections.filter((_, i) => i !== index) }))}
                  />
                ))}
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={draft.sections.length >= TEMPLATE_LIMITS.sections}
                    onClick={() => setDraft((d) => ({ ...d, sections: [...d.sections, emptySection()] }))}
                  >
                    <Plus aria-hidden="true" />
                    Add section
                  </Button>
                </div>
              </div>
            </div>

            {showProblem && problem ? (
              <p role="alert" className="text-small text-rec">
                {problem}
              </p>
            ) : null}

            <DialogFooter className="sm:justify-between">
              <div>
                {removeKind ? (
                  <Button type="button" variant="plain" onClick={() => setConfirmRemove(true)} disabled={busy}>
                    {removeKind === 'restore' ? 'Restore original' : 'Delete template'}
                  </Button>
                ) : null}
              </div>
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busy}>
                  {saving ? <Spinner size={12} /> : null}
                  Save
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={(isOpen) => {
          if (!isOpen && !removing) setConfirmRemove(false);
        }}
        title={removeKind === 'restore' ? `Restore “${template?.name}”?` : `Delete “${template?.name}”?`}
        description={
          removeKind === 'restore'
            ? 'Your changes to this template will be lost.'
            : "Summaries already made with it stay as they are. You can't undo this."
        }
        confirmLabel={removeKind === 'restore' ? 'Restore' : 'Delete'}
        tone={removeKind === 'restore' ? 'primary' : 'danger'}
        busy={removing}
        onConfirm={remove}
      />
    </>
  );
}

function SectionEditor({
  index,
  count,
  section,
  onChange,
  onMove,
  onRemove,
}: {
  index: number;
  count: number;
  section: TemplateSection;
  onChange: (change: Partial<TemplateSection>) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const name = section.title.trim() || `Section ${index + 1}`;
  return (
    <fieldset className="flex flex-col gap-3 rounded-card bg-fill p-3">
      <legend className="sr-only">{name}</legend>
      <div className="flex items-end gap-2">
        <Field label="Title" className="min-w-0 flex-1">
          <Input
            value={section.title}
            maxLength={TEMPLATE_LIMITS.title}
            onChange={(e) => onChange({ title: e.target.value })}
            placeholder="Next steps"
          />
        </Field>
        <Field label="Format" className="w-32 shrink-0">
          <NativeSelect value={section.format} onChange={(e) => onChange({ format: e.target.value as SectionFormat })}>
            {(Object.keys(SECTION_FORMAT_LABELS) as SectionFormat[]).map((format) => (
              <option key={format} value={format}>
                {SECTION_FORMAT_LABELS[format]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <div className="flex shrink-0 gap-0.5">
          <IconButton label={`Move ${name} up`} size="md" disabled={index === 0} onClick={() => onMove(index - 1)}>
            <ArrowUp aria-hidden="true" />
          </IconButton>
          <IconButton
            label={`Move ${name} down`}
            size="md"
            disabled={index === count - 1}
            onClick={() => onMove(index + 1)}
          >
            <ArrowDown aria-hidden="true" />
          </IconButton>
          <IconButton label={`Remove ${name}`} size="md" disabled={count === 1} onClick={onRemove}>
            <Trash2 aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      <Field label="What to write">
        <Textarea
          value={section.instruction}
          maxLength={TEMPLATE_LIMITS.instruction}
          onChange={(e) => onChange({ instruction: e.target.value })}
          placeholder="List the agreed next steps, with who does each one and by when."
        />
      </Field>
      {section.format === 'list' ? (
        <Field label="Layout of each item" hint="Optional. For example a Markdown table header.">
          <Textarea
            value={section.item_format ?? ''}
            maxLength={TEMPLATE_LIMITS.itemFormat}
            onChange={(e) => onChange({ item_format: e.target.value })}
            rows={2}
            className="font-mono"
            placeholder={'| Owner | Task | Due |\n| --- | --- | --- |'}
          />
        </Field>
      ) : null}
    </fieldset>
  );
}
