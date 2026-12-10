import { describe, expect, test } from 'bun:test';
import {
  draftFromTemplate,
  draftProblem,
  moveItem,
  newTemplateDraft,
  templateFromDraft,
  type EditableTemplate,
} from '../../src/lib/summary-templates';

const stored: EditableTemplate = {
  id: 'client_call',
  name: 'Client call',
  description: 'Needs and next steps',
  custom: true,
  builtin: false,
  sections: [
    { title: 'Needs', instruction: 'What the client asked for.', format: 'paragraph' },
    { title: 'Next steps', instruction: 'Who does what.', format: 'list', example_item_format: '| Owner | Task |' },
  ],
};

describe('summary templates', () => {
  test('a draft shows the older example format as the item format', () => {
    const draft = draftFromTemplate(stored);
    expect(draft.sections[1].item_format).toBe('| Owner | Task |');
    expect(draft.sections[0].item_format).toBe('');
  });

  test('saving trims text and keeps item formats only on list sections', () => {
    const draft = draftFromTemplate(stored);
    draft.name = '  Client call ';
    draft.sections[0].item_format = 'ignored';
    const saved = templateFromDraft(draft);
    expect(saved.name).toBe('Client call');
    expect(saved.sections[0]).toEqual({ title: 'Needs', instruction: 'What the client asked for.', format: 'paragraph' });
    expect(saved.sections[1].item_format).toBe('| Owner | Task |');
  });

  test('reports the first thing missing', () => {
    const draft = newTemplateDraft();
    expect(draftProblem(draft)).toBe('Add a name.');
    draft.name = 'Retro';
    expect(draftProblem(draft)).toBe('Add a description.');
    draft.description = 'What went well';
    expect(draftProblem(draft)).toBe('Section 1 needs a title.');
    draft.sections[0].title = 'Wins';
    expect(draftProblem(draft)).toBe('“Wins” needs an instruction.');
    draft.sections[0].instruction = 'List what went well.';
    expect(draftProblem(draft)).toBeNull();
    draft.sections = [];
    expect(draftProblem(draft)).toBe('Add at least one section.');
  });

  test('moves sections within the list', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b', 'c'], 2, 5)).toEqual(['a', 'b', 'c']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  });
});
