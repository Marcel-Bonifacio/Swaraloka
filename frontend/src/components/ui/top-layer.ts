/**
 * Stack of open modal <dialog> elements, most recent last.
 *
 * showModal() puts a dialog in the browser top layer and makes everything outside it inert, so
 * toasts rendered elsewhere would sit behind the backdrop and could not be clicked. The Toaster
 * subscribes here and moves its outlet into the topmost open dialog.
 */
const stack: HTMLElement[] = [];
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

/** Mark a dialog as the topmost modal (moves it to the top if already listed). */
export function pushModal(element: HTMLElement): void {
  const index = stack.indexOf(element);
  if (index !== -1) stack.splice(index, 1);
  stack.push(element);
  notify();
}

export function removeModal(element: HTMLElement): void {
  const index = stack.indexOf(element);
  if (index === -1) return;
  stack.splice(index, 1);
  notify();
}

/** The topmost open modal dialog, or null. */
export function topModal(): HTMLElement | null {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].isConnected) return stack[i];
  }
  return null;
}

export function subscribeModals(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
