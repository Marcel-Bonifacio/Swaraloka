import { useCallback, useEffect, useLayoutEffect as useLayoutEffectClient, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

export type Side = 'top' | 'right' | 'bottom' | 'left';
export type Align = 'start' | 'center' | 'end';

const VIEWPORT_MARGIN = 8;

/** useLayoutEffect in the browser, useEffect where there is no DOM (server rendering in tests). */
export const useIsomorphicLayoutEffect = typeof document !== 'undefined' ? useLayoutEffectClient : useEffect;

function compute(anchor: DOMRect, content: DOMRect, side: Side, align: Align, offset: number) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // Flip to the opposite side when there is not enough room.
  let finalSide = side;
  if (side === 'bottom' && anchor.bottom + offset + content.height > vh && anchor.top - offset - content.height >= 0) finalSide = 'top';
  else if (side === 'top' && anchor.top - offset - content.height < 0 && anchor.bottom + offset + content.height <= vh) finalSide = 'bottom';
  else if (side === 'right' && anchor.right + offset + content.width > vw && anchor.left - offset - content.width >= 0) finalSide = 'left';
  else if (side === 'left' && anchor.left - offset - content.width < 0 && anchor.right + offset + content.width <= vw) finalSide = 'right';

  let top: number;
  let left: number;
  if (finalSide === 'top' || finalSide === 'bottom') {
    top = finalSide === 'bottom' ? anchor.bottom + offset : anchor.top - offset - content.height;
    if (align === 'start') left = anchor.left;
    else if (align === 'end') left = anchor.right - content.width;
    else left = anchor.left + anchor.width / 2 - content.width / 2;
  } else {
    left = finalSide === 'right' ? anchor.right + offset : anchor.left - offset - content.width;
    if (align === 'start') top = anchor.top;
    else if (align === 'end') top = anchor.bottom - content.height;
    else top = anchor.top + anchor.height / 2 - content.height / 2;
  }

  left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - content.width - VIEWPORT_MARGIN));
  top = Math.max(VIEWPORT_MARGIN, Math.min(top, vh - content.height - VIEWPORT_MARGIN));
  return { top, left, side: finalSide };
}

/**
 * Position `contentRef` next to `anchorRef` with `position: fixed`.
 * Recomputes on open, resize and scroll. Returns the style and the side actually used.
 */
export function useAnchoredPosition(
  anchorRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  open: boolean,
  { side = 'bottom', align = 'center', sideOffset = 6 }: { side?: Side; align?: Align; sideOffset?: number } = {},
): { style: CSSProperties; side: Side } {
  const [pos, setPos] = useState<{ top: number; left: number; side: Side } | null>(null);

  const update = useCallback(() => {
    const anchor = anchorRef.current;
    const content = contentRef.current;
    if (!anchor || !content) return;
    setPos(compute(anchor.getBoundingClientRect(), content.getBoundingClientRect(), side, align, sideOffset));
  }, [anchorRef, contentRef, side, align, sideOffset]);

  useIsomorphicLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    update();
  }, [open, update]);

  useEffect(() => {
    if (!open) return;
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    if (observer && contentRef.current) observer.observe(contentRef.current);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      observer?.disconnect();
    };
  }, [open, update, contentRef]);

  const style: CSSProperties = pos
    ? { position: 'fixed', top: pos.top, left: pos.left }
    : { position: 'fixed', top: 0, left: 0, opacity: 0, pointerEvents: 'none' }; // not hidden: content must stay focusable
  return { style, side: pos?.side ?? side };
}

/**
 * Portal for floating content. Inside an open modal <dialog> the content must live in
 * the dialog (the rest of the page is inert), otherwise it goes to document.body.
 */
export function FloatingPortal({ anchor, children }: { anchor: HTMLElement | null; children: ReactNode }) {
  if (typeof document === 'undefined') return null;
  const container = (anchor?.closest('dialog[open]') as HTMLElement | null) ?? document.body;
  return createPortal(children, container);
}

/** Close on outside pointer down and on Escape while `open`. */
export function useDismiss(
  open: boolean,
  onDismiss: () => void,
  refs: Array<RefObject<HTMLElement | null>>,
) {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && refs.some((ref) => ref.current?.contains(target))) return;
      onDismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Keep the Escape from also closing a surrounding dialog.
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
    // refs are stable objects
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, onDismiss]);
}
