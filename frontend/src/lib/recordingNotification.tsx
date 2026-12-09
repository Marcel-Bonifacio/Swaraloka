import { toast } from 'sonner';

/*
 * The recording-consent reminder: "Let everyone know this meeting is being recorded." with "OK"
 * and a "Don't show again" checkbox. The preference lives in the plugin store
 * (preferences.json, `show_recording_notification`).
 *
 * The toast closes by itself when the recording stops: dismissRecordingNotification() is called
 * by the stop flow, and the toast also listens for the native `recording-stopped` event so a stop
 * from the tray closes it too.
 */

let activeToastId: string | number | null = null;
let stopUnlisten: (() => void) | null = null;
/**
 * Bumped by every dismiss. showRecordingNotification() notes it before its first await and gives
 * up if it changed, so a stop that lands while the preference is loading leaves no reminder.
 */
let generation = 0;

function releaseStopListener() {
  const unlisten = stopUnlisten;
  stopUnlisten = null;
  unlisten?.();
}

/** Closes the consent reminder if it is showing. Safe to call at any time. */
export function dismissRecordingNotification(): void {
  generation += 1;
  const id = activeToastId;
  activeToastId = null;
  releaseStopListener();
  if (id !== null) toast.dismiss(id);
}

/**
 * Shows the consent reminder unless the user turned it off. Never throws: a failure here must
 * not affect the recording.
 */
export async function showRecordingNotification(): Promise<void> {
  const ticket = generation;
  try {
    const { Store } = await import('@tauri-apps/plugin-store');
    const store = await Store.load('preferences.json');
    const showNotification = (await store.get<boolean>('show_recording_notification')) ?? true;
    if (!showNotification) return;
    // The recording stopped (or another reminder started) while the preference was loading.
    if (ticket !== generation) return;

    // Only one reminder at a time.
    dismissRecordingNotification();

    let dontShowAgain = false;
    const forget = () => {
      if (activeToastId === toastId) {
        activeToastId = null;
        releaseStopListener();
      }
    };

    const toastId = toast('Let everyone know this meeting is being recorded.', {
      description: (
        <div className="mt-2 flex min-w-[260px] items-center justify-between gap-3">
          <label className="flex cursor-pointer select-none items-center gap-2 text-footnote text-muted">
            <input
              type="checkbox"
              onChange={(e) => {
                dontShowAgain = e.target.checked;
              }}
              className="size-4 rounded accent-brand"
            />
            Don't show again
          </label>
          <button
            type="button"
            onClick={async () => {
              if (dontShowAgain) {
                try {
                  const { Store } = await import('@tauri-apps/plugin-store');
                  const prefs = await Store.load('preferences.json');
                  await prefs.set('show_recording_notification', false);
                  await prefs.save();
                } catch (error) {
                  console.error('Failed to save recording notification preference:', error);
                }
              }
              toast.dismiss(toastId);
            }}
            className="inline-flex h-7 shrink-0 items-center rounded-full bg-brand px-3 text-small font-medium text-on-brand transition-colors hover:bg-brand-2"
          >
            OK
          </button>
        </div>
      ),
      duration: 10000,
      position: 'bottom-right',
      onDismiss: forget,
      onAutoClose: forget,
    });
    activeToastId = toastId;

    // Close the reminder when the recording stops, whichever way it was stopped.
    try {
      const { listen } = await import('@tauri-apps/api/event');
      const unlisten = await listen('recording-stopped', () => dismissRecordingNotification());
      if (activeToastId === toastId && stopUnlisten === null) stopUnlisten = unlisten;
      else unlisten(); // already closed (or replaced) while the listener was being set up
    } catch (error) {
      console.error('Failed to watch for the recording stop:', error);
    }
  } catch (notificationError) {
    console.error('Failed to show recording notification:', notificationError);
  }
}
