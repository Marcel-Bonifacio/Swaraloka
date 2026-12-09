import React from 'react';

interface ImportDropOverlayProps {
  visible: boolean;
}

/**
 * Full-window hint shown while an audio file is dragged over the app: --bg at 90% with a dashed
 * --border outline and one line of text. No blur. It never catches pointer events.
 */
export function ImportDropOverlay({ visible }: ImportDropOverlayProps) {
  if (!visible) return null;

  return (
    <div
      className="pointer-events-none fixed inset-0 z-50 flex bg-bg/90 p-4"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-1 items-center justify-center rounded-panel border-2 border-dashed border-border">
        <p className="text-headline text-ink">Drop audio to import</p>
      </div>
    </div>
  );
}
