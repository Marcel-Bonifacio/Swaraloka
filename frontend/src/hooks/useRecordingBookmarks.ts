import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/**
 * The marks of the current recording, from the button, tray or shortcut. Loads the list when a
 * recording is running (also after a reload) and keeps it until the next recording starts.
 */
export function useRecordingBookmarks(isRecording: boolean): number[] {
  const [marks, setMarks] = useState<number[]>([]);

  useEffect(() => {
    if (!isRecording) return;
    let active = true;
    invoke<number[]>('get_recording_bookmarks')
      .then((list) => {
        if (active) setMarks(list ?? []);
      })
      .catch((error) => console.warn('Marked moments not loaded:', error));
    const unlisten = listen<{ at: number }>('bookmark-added', (event) => {
      const at = event.payload?.at;
      if (typeof at !== 'number') return;
      setMarks((list) => (list.includes(at) ? list : [...list, at]));
    });
    return () => {
      active = false;
      void unlisten.then((stop) => stop());
    };
  }, [isRecording]);

  return marks;
}
