// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { autoScrollStep, useDragAutoScroll, EDGE_ZONE, MAX_STEP } from '../../web/src/useDragAutoScroll.ts';

// jsdom has no DragEvent, so testing-library would fire a plain Event and drop clientY.
if (!('DragEvent' in window)) Object.defineProperty(window, 'DragEvent', { value: class DragEvent extends MouseEvent {}, configurable: true });

describe('autoScrollStep', () => {
  const H = 800;

  it('is 0 outside the edge zones', () => {
    for (const y of [EDGE_ZONE, 200, 400, H - EDGE_ZONE]) expect(autoScrollStep(y, H)).toBe(0);
  });

  it('scrolls up near the top and down near the bottom', () => {
    expect(autoScrollStep(40, H)).toBeLessThan(0);
    expect(autoScrollStep(H - 40, H)).toBeGreaterThan(0);
    expect(autoScrollStep(EDGE_ZONE - 1, H)).toBeLessThan(0);
    expect(autoScrollStep(H - EDGE_ZONE + 1, H)).toBeGreaterThan(0);
  });

  it('is faster the closer the pointer is to the edge, up to the maximum', () => {
    expect(Math.abs(autoScrollStep(10, H))).toBeGreaterThan(Math.abs(autoScrollStep(60, H)));
    expect(Math.abs(autoScrollStep(H - 10, H))).toBeGreaterThan(Math.abs(autoScrollStep(H - 60, H)));
    expect(autoScrollStep(0, H)).toBe(-MAX_STEP);
    expect(autoScrollStep(H, H)).toBe(MAX_STEP);
    expect(autoScrollStep(-50, H)).toBe(-MAX_STEP);
  });

  it('is 0 for unusable input', () => {
    expect(autoScrollStep(Number.NaN, H)).toBe(0);
    expect(autoScrollStep(10, 0)).toBe(0);
  });
});

describe('useDragAutoScroll', () => {
  let frames: Map<number, () => void>;
  let next: number;
  const runFrame = () => { const all = [...frames.values()]; frames.clear(); all.forEach((f) => f()); };
  const scrollBy = vi.fn();

  beforeEach(() => {
    frames = new Map();
    next = 1;
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { frames.set(next, cb); return next++; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
    vi.stubGlobal('scrollBy', scrollBy);
    vi.stubGlobal('innerHeight', 800);
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); scrollBy.mockClear(); });

  const Probe = ({ active }: { active: boolean }) => { useDragAutoScroll(active); return null; };
  const over = (clientY: number) => fireEvent.dragOver(document.body, { clientY });

  it('scrolls every frame while the pointer is held still in an edge zone, and stops when it leaves', () => {
    render(<Probe active />);
    over(10);
    runFrame();
    runFrame();
    expect(scrollBy).toHaveBeenCalledTimes(2);
    expect(scrollBy.mock.calls[0]![1]).toBeLessThan(0);
    over(790);
    runFrame();
    expect(scrollBy.mock.calls[2]![1]).toBeGreaterThan(0);
    over(400);
    runFrame();
    expect(scrollBy).toHaveBeenCalledTimes(3);
  });

  it('does nothing when no drag is active', () => {
    render(<Probe active={false} />);
    over(10);
    expect(frames.size).toBe(0);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it('stops on drop and on dragend, and leaves no frame behind', () => {
    for (const end of ['drop', 'dragEnd'] as const) {
      const { unmount } = render(<Probe active />);
      over(10);
      runFrame();
      scrollBy.mockClear();
      fireEvent[end](document.body);
      expect(frames.size).toBe(0);
      runFrame();
      expect(scrollBy).not.toHaveBeenCalled();
      unmount();
    }
  });

  it('stops when the drag becomes inactive and on unmount', () => {
    const { rerender, unmount } = render(<Probe active />);
    over(10);
    rerender(<Probe active={false} />);
    expect(frames.size).toBe(0);
    rerender(<Probe active />);
    expect(frames.size).toBe(1);
    unmount();
    expect(frames.size).toBe(0);
    over(10);
    runFrame();
    expect(scrollBy).not.toHaveBeenCalled();
  });
});
