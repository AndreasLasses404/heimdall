import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type ModalProps = {
  role?: 'dialog' | 'alertdialog';
  /** The accessible name when there is no visible heading to point at. */
  label?: string;
  /** The id of the heading that names the dialog. */
  labelledBy?: string;
  describedBy?: string;
  /** Escape asks for this, and so does a click on the backdrop when closeOnBackdrop is set. */
  onClose: () => void;
  /** Close on a click that starts and ends on the backdrop (a drag out of a text field does not count). */
  closeOnBackdrop?: boolean;
  /** Where focus goes when the modal closes. Defaults to whatever had focus when it opened. */
  returnFocus?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
};

/**
 * A modal over a dark backdrop. It is rendered into document.body (a fixed overlay, outside any draggable card), keeps Tab
 * and Shift+Tab inside, closes on Escape, and gives focus back when it goes away. A child with autoFocus keeps its focus;
 * otherwise the first control gets it.
 */
export function Modal({ role = 'dialog', label, labelledBy, describedBy, onClose, closeOnBackdrop, returnFocus, className, children }: ModalProps) {
  const box = useRef<HTMLDivElement>(null);
  const pressOnBackdrop = useRef(false);
  const close = useRef(onClose);
  close.current = onClose;
  // Read while rendering: a child's autoFocus runs before any effect and would hide what had focus before.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);

  useLayoutEffect(() => {
    const el = box.current;
    if (el && !el.contains(document.activeElement)) (el.querySelector<HTMLElement>(FOCUSABLE) ?? el).focus();
    return () => {
      const back = returnFocus?.current ?? opener;
      if (back && back !== document.body && back.isConnected) back.focus();
    };
    // Opening and closing only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = box.current;
      if (!el) return;
      if (e.key === 'Escape') { e.preventDefault(); close.current(); return; }
      if (e.key !== 'Tab') return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) { e.preventDefault(); el.focus(); return; }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (!el.contains(active)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
      else if (e.shiftKey && (active === first || active === el)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return createPortal(
    <div className="modal-backdrop"
      onMouseDown={(e) => { pressOnBackdrop.current = e.target === e.currentTarget; }}
      onClick={(e) => {
        // A click with no mousedown before it (keyboard, tests) counts as starting on the backdrop.
        const started = pressOnBackdrop.current || e.detail === 0;
        pressOnBackdrop.current = false;
        if (closeOnBackdrop && started && e.target === e.currentTarget) onClose();
      }}>
      <div ref={box} role={role} aria-modal="true" aria-label={labelledBy ? undefined : label} aria-labelledby={labelledBy}
        aria-describedby={describedBy} tabIndex={-1} className={`stone modal${className ? ` ${className}` : ''}`}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
