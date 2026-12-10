import { useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { detectedTitle, MEETING_DETECTED_EVENT, MEETING_DETECTED_TOAST } from '@/lib/meeting-detection';

/** Offers to record when another app starts using the microphone. Renders nothing itself. */
export function MeetingDetectionPrompt() {
  const { handleRecordingToggle } = useSidebar();
  const { isRecording } = useRecordingState();
  const latest = useRef({ handleRecordingToggle, isRecording });
  latest.current = { handleRecordingToggle, isRecording };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen(MEETING_DETECTED_EVENT, (event) => {
      if (latest.current.isRecording) return;
      toast(detectedTitle(event.payload), {
        id: MEETING_DETECTED_TOAST,
        description: 'Record this meeting?',
        duration: 60_000,
        action: {
          label: 'Record',
          onClick: () => {
            if (!latest.current.isRecording) latest.current.handleRecordingToggle();
          },
        },
      });
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((error) => console.error('Meeting detection listener failed:', error));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // A recording started some other way answers the offer.
  useEffect(() => {
    if (isRecording) toast.dismiss(MEETING_DETECTED_TOAST);
  }, [isRecording]);

  return null;
}
