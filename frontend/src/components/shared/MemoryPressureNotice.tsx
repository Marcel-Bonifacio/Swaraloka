import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { lowMemoryNotice, type MemoryPressure } from '@/lib/memory-tier';

/** Shows one notice each time the native memory watchdog reports low memory. */
export function MemoryPressureNotice() {
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    listen<MemoryPressure>('memory-pressure', (event) => {
      const { title, description } = lowMemoryNotice(event.payload);
      toast(title, { id: 'memory-pressure', description, duration: 10_000 });
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch((error) => console.error('Could not listen for low-memory notices:', error));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
  return null;
}
