import { useEffect } from 'react';

/** How close (px) to the top or bottom of the window the pointer must be for the page to scroll. */
export const EDGE_ZONE = 80;
/** The fastest scroll, in px per animation frame, reached at the very edge. */
export const MAX_STEP = 20;

/**
 * How far to scroll (px per frame) while dragging with the pointer at `clientY` in a window `viewportHeight` tall:
 * 0 outside the edge zones, negative (up) near the top, positive (down) near the bottom, faster closer to the edge.
 */
export function autoScrollStep(clientY: number, viewportHeight: number): number {
  if (!Number.isFinite(clientY) || !Number.isFinite(viewportHeight) || viewportHeight <= 0) return 0;
  const top = clientY;
  const bottom = viewportHeight - clientY;
  if (top >= EDGE_ZONE && bottom >= EDGE_ZONE) return 0;
  const speed = (distance: number) => Math.max(1, Math.round(MAX_STEP * Math.min(1, (EDGE_ZONE - distance) / EDGE_ZONE)));
  return top <= bottom ? -speed(top) : speed(bottom);
}

/**
 * While `active` (a drag is in progress), scrolls the page when the pointer is near the top or bottom edge of the window.
 * The browser's own drag does not reliably scroll the page. Everything is released when the drag ends or on unmount.
 */
export function useDragAutoScroll(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let y: number | undefined;
    let frame = 0;
    const tick = () => {
      const step = y === undefined ? 0 : autoScrollStep(y, window.innerHeight);
      if (step !== 0) window.scrollBy(0, step);
      frame = requestAnimationFrame(tick);
    };
    const onOver = (e: DragEvent) => { y = e.clientY; };
    // Capture, so a card that stops the event from bubbling cannot leave the loop running.
    const stop = () => { y = undefined; cancelAnimationFrame(frame); };
    const release = () => {
      stop();
      document.removeEventListener('dragover', onOver, true);
      document.removeEventListener('dragend', release, true);
      document.removeEventListener('drop', release, true);
    };
    document.addEventListener('dragover', onOver, true);
    document.addEventListener('dragend', release, true);
    document.addEventListener('drop', release, true);
    frame = requestAnimationFrame(tick);
    return release;
  }, [active]);
}
