import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { toast } from 'sonner';

export type SecondPassState = 'checking' | 'running' | 'idle';

interface RetranscriptionEvent {
  meeting_id: string;
  progress_percentage?: number;
}

/**
 * Follows the second pass for a meeting that was just recorded: shows its progress and reports
 * 'idle' once it is done (or was never running), so the summary can wait for the new transcript.
 */
export function useSecondPass(meetingId: string | null, enabled: boolean, onUpdated: () => void): SecondPassState {
  const [state, setState] = useState<SecondPassState>(enabled && meetingId ? 'checking' : 'idle');
  const onUpdatedRef = useRef(onUpdated);
  useEffect(() => {
    onUpdatedRef.current = onUpdated;
  }, [onUpdated]);

  useEffect(() => {
    if (!enabled || !meetingId) {
      setState('idle');
      return;
    }
    setState('checking');
    const toastId = `second-pass-${meetingId}`;
    let cancelled = false;
    let running = false;
    const unlisteners: UnlistenFn[] = [];
    const keep = (unlisten: UnlistenFn) => (cancelled ? unlisten() : unlisteners.push(unlisten));
    const finish = () => {
      running = false;
      setState('idle');
    };

    void (async () => {
      try {
        // Listen before asking, so a pass that ends in between isn't missed.
        keep(
          await listen<RetranscriptionEvent>('retranscription-progress', ({ payload }) => {
            if (!running || payload.meeting_id !== meetingId) return;
            const percent = Math.round(payload.progress_percentage ?? 0);
            toast.loading(`Improving the transcript… ${percent}%`, { id: toastId });
          }),
        );
        keep(
          await listen<RetranscriptionEvent>('retranscription-complete', ({ payload }) => {
            if (!running || payload.meeting_id !== meetingId) return;
            toast.success('Transcript updated.', { id: toastId });
            finish();
            onUpdatedRef.current();
          }),
        );
        keep(
          await listen<RetranscriptionEvent>('retranscription-error', ({ payload }) => {
            if (!running || payload.meeting_id !== meetingId) return;
            toast("Couldn't finish the second pass. The first transcript is kept.", { id: toastId });
            finish();
          }),
        );
        const current = await invoke<string | null>('tuning_second_pass_status');
        if (cancelled) return;
        if (current === meetingId) {
          running = true;
          setState('running');
          toast.loading('Improving the transcript…', { id: toastId });
        } else {
          setState('idle');
        }
      } catch (error) {
        console.warn('Could not follow the second pass:', error);
        if (!cancelled) setState('idle');
      }
    })();

    return () => {
      cancelled = true;
      if (running) toast.dismiss(toastId);
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [meetingId, enabled]);

  return state;
}
