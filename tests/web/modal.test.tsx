// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { Modal } from '../../web/src/components/Modal.tsx';

describe('Modal', () => {
  afterEach(cleanup);

  const show = (closeOnBackdrop?: boolean) => {
    const onClose = vi.fn();
    render(<Modal label="Test" onClose={onClose} closeOnBackdrop={closeOnBackdrop}><input aria-label="Field" /></Modal>);
    return { onClose, backdrop: document.querySelector('.modal-backdrop')!, field: screen.getByLabelText('Field') };
  };

  it('ignores a click on the backdrop by default', () => {
    const { onClose, backdrop } = show();
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('with closeOnBackdrop, closes on a click on the backdrop but not on one inside the dialog', () => {
    const { onClose, backdrop } = show(true);
    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop, { detail: 1 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('with closeOnBackdrop, does not close when a press starts inside and ends on the backdrop', () => {
    const { onClose, backdrop, field } = show(true);
    fireEvent.mouseDown(field);
    fireEvent.click(backdrop, { detail: 1 });
    expect(onClose).not.toHaveBeenCalled();
  });
});
