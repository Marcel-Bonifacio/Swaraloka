/** Summary templates as the native template commands send and receive them. */

export type SectionFormat = 'paragraph' | 'list' | 'string';

export const SECTION_FORMAT_LABELS: Record<SectionFormat, string> = {
  paragraph: 'Paragraph',
  list: 'List',
  string: 'Single line',
};

export interface TemplateSection {
  title: string;
  instruction: string;
  format: SectionFormat;
  item_format?: string | null;
  example_item_format?: string | null;
}

export interface TemplateInfo {
  id: string;
  name: string;
  description: string;
  /** In the user's templates folder: made by them, or their edited copy of a built-in one. */
  custom: boolean;
  /** Ships with the app. With `custom`, the user's copy replaces it. */
  builtin: boolean;
}

export interface EditableTemplate extends TemplateInfo {
  sections: TemplateSection[];
}

/** What the editor holds while the user changes a template. */
export interface TemplateDraft {
  name: string;
  description: string;
  sections: TemplateSection[];
}

/** The limits the native side enforces when saving. */
export const TEMPLATE_LIMITS = {
  name: 80,
  description: 300,
  sections: 20,
  title: 80,
  instruction: 1000,
  itemFormat: 500,
} as const;

export function emptySection(): TemplateSection {
  return { title: '', instruction: '', format: 'paragraph', item_format: '' };
}

export function newTemplateDraft(): TemplateDraft {
  return { name: '', description: '', sections: [emptySection()] };
}

/** A draft of `template`, with the older `example_item_format` shown as the item format. */
export function draftFromTemplate(template: EditableTemplate): TemplateDraft {
  return {
    name: template.name,
    description: template.description,
    sections: template.sections.map((section) => ({
      title: section.title,
      instruction: section.instruction,
      format: section.format,
      item_format: section.item_format ?? section.example_item_format ?? '',
    })),
  };
}

/** The first problem that would stop the draft from saving, or null. */
export function draftProblem(draft: TemplateDraft): string | null {
  if (!draft.name.trim()) return 'Add a name.';
  if (draft.name.trim().length > TEMPLATE_LIMITS.name)
    return `Use a name of at most ${TEMPLATE_LIMITS.name} characters.`;
  if (!draft.description.trim()) return 'Add a description.';
  if (draft.description.trim().length > TEMPLATE_LIMITS.description) {
    return `Use a description of at most ${TEMPLATE_LIMITS.description} characters.`;
  }
  if (draft.sections.length === 0) return 'Add at least one section.';
  for (const [i, section] of draft.sections.entries()) {
    const which = section.title.trim() ? `“${section.title.trim()}”` : `Section ${i + 1}`;
    if (!section.title.trim()) return `${which} needs a title.`;
    if (!section.instruction.trim()) return `${which} needs an instruction.`;
    if (section.instruction.trim().length > TEMPLATE_LIMITS.instruction) {
      return `${which}: use an instruction of at most ${TEMPLATE_LIMITS.instruction} characters.`;
    }
  }
  return null;
}

/** The draft as the save command expects it: trimmed, with an item format only on list sections. */
export function templateFromDraft(draft: TemplateDraft): TemplateDraft {
  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    sections: draft.sections.map((section) => {
      const itemFormat = section.format === 'list' ? section.item_format?.trim() : undefined;
      return {
        title: section.title.trim(),
        instruction: section.instruction.trim(),
        format: section.format,
        ...(itemFormat ? { item_format: itemFormat } : {}),
      };
    }),
  };
}

/** `items` with the item at `from` moved to `to` (clamped to the list). */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
  const target = Math.max(0, Math.min(items.length - 1, to));
  if (from === target || from < 0 || from >= items.length) return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(target, 0, item);
  return next;
}
