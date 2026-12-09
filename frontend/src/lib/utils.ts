/**
 * Detects if an error message indicates that Ollama is not installed or not running
 * @param errorMessage - The error message to check
 * @returns true if the error indicates Ollama is not installed/running
 */
export function isOllamaNotInstalledError(errorMessage: string): boolean {
  if (!errorMessage) return false;

  const lowerError = errorMessage.toLowerCase();

  // Check for common patterns that indicate Ollama is not installed or not running
  const patterns = [
    'cannot connect',
    'connection refused',
    'cli not found',
    'not in path',
    'ollama cli not found',
    'not found or not in path',
    'please check if the server is running',
    'please check if the ollama server is running',
    'econnrefused',
  ];

  return patterns.some(pattern => lowerError.includes(pattern));
}

/** True when keyboard focus is in a place where "/" is typed text (input, textarea, editable). */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!target.closest('[contenteditable="true"]');
}

/**
 * Whether a key press should move focus to the sidebar search: a plain "/" outside text fields,
 * menus and open dialogs (the field behind a dialog can't take focus).
 */
export function shouldFocusSearchOnSlash(
  event: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'isComposing' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target'>,
  activeElement: Element | null,
  dialogOpen: boolean,
): boolean {
  if (event.key !== '/' || event.defaultPrevented || event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (isTypingTarget(event.target) || isTypingTarget(activeElement)) return false;
  if (dialogOpen) return false;
  if (typeof HTMLElement !== 'undefined' && event.target instanceof HTMLElement && event.target.closest('[role="menu"]')) {
    return false;
  }
  return true;
}
