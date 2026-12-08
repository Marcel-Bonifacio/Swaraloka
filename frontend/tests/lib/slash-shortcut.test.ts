import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { isTypingTarget, shouldFocusSearchOnSlash } from '../../src/lib/utils';

/** Minimal stand-in for DOM elements (bun runs without a DOM). */
class FakeElement {
  constructor(
    public tagName: string,
    public isContentEditable = false,
    private matches: string[] = [],
  ) {}
  closest(selector: string) {
    return this.matches.includes(selector) ? this : null;
  }
}

const hadHTMLElement = 'HTMLElement' in globalThis;
const originalHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
beforeAll(() => {
  (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeElement;
});
afterAll(() => {
  if (hadHTMLElement) (globalThis as { HTMLElement?: unknown }).HTMLElement = originalHTMLElement;
  else Reflect.deleteProperty(globalThis, 'HTMLElement');
});

const body = () => new FakeElement('BODY');
const key = (overrides: Partial<Parameters<typeof shouldFocusSearchOnSlash>[0]> = {}) => ({
  key: '/',
  defaultPrevented: false,
  isComposing: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  target: body() as unknown as EventTarget,
  ...overrides,
});

describe('isTypingTarget', () => {
  test('treats text fields and editable content as typing targets', () => {
    expect(isTypingTarget(new FakeElement('INPUT') as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(new FakeElement('TEXTAREA') as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(new FakeElement('SELECT') as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(new FakeElement('DIV', true) as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(new FakeElement('SPAN', false, ['[contenteditable="true"]']) as unknown as EventTarget)).toBe(true);
  });

  test('ignores other elements and non-elements', () => {
    expect(isTypingTarget(new FakeElement('BUTTON') as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget({} as EventTarget)).toBe(false);
  });
});

describe('shouldFocusSearchOnSlash', () => {
  test('a plain "/" outside text fields focuses search', () => {
    expect(shouldFocusSearchOnSlash(key(), body() as unknown as Element, false)).toBe(true);
  });

  test('other keys and modified presses do nothing', () => {
    expect(shouldFocusSearchOnSlash(key({ key: 'a' }), null, false)).toBe(false);
    expect(shouldFocusSearchOnSlash(key({ metaKey: true }), null, false)).toBe(false);
    expect(shouldFocusSearchOnSlash(key({ ctrlKey: true }), null, false)).toBe(false);
    expect(shouldFocusSearchOnSlash(key({ altKey: true }), null, false)).toBe(false);
    expect(shouldFocusSearchOnSlash(key({ isComposing: true }), null, false)).toBe(false);
    expect(shouldFocusSearchOnSlash(key({ defaultPrevented: true }), null, false)).toBe(false);
  });

  test('typing "/" in a text field types it', () => {
    const input = new FakeElement('INPUT');
    expect(shouldFocusSearchOnSlash(key({ target: input as unknown as EventTarget }), null, false)).toBe(false);
    expect(shouldFocusSearchOnSlash(key(), input as unknown as Element, false)).toBe(false);
  });

  test('not while a dialog is open or a menu has focus', () => {
    expect(shouldFocusSearchOnSlash(key(), null, true)).toBe(false);
    const menuItem = new FakeElement('BUTTON', false, ['[role="menu"]']);
    expect(shouldFocusSearchOnSlash(key({ target: menuItem as unknown as EventTarget }), null, false)).toBe(false);
  });
});
