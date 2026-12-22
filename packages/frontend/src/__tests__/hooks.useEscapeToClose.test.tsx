import { describe, it, expect, vi } from 'vitest';
import { renderHook, fireEvent } from '@testing-library/react';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';
import { useHotkey } from '../hooks/useHotkey.js';

// Dispatched on <body> rather than document so the event really travels:
// capture at document, then bubble back up to it, as a keypress in the app does.
function pressEscape(opts?: Partial<KeyboardEventInit>) {
  fireEvent.keyDown(document.body, { key: 'Escape', ...opts });
}

describe('useEscapeToClose', () => {
  it('closes the dialog on Escape', () => {
    const onClose = vi.fn();
    renderHook(() => useEscapeToClose(onClose));
    pressEscape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores other keys and modified Escape', () => {
    const onClose = vi.fn();
    renderHook(() => useEscapeToClose(onClose));
    fireEvent.keyDown(document.body, { key: 'Enter' });
    pressEscape({ ctrlKey: true });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes only the topmost of several open dialogs, one per keypress', () => {
    const lower = vi.fn();
    const upper = vi.fn();
    renderHook(() => useEscapeToClose(lower));
    const top = renderHook(() => useEscapeToClose(upper));

    pressEscape();
    expect(upper).toHaveBeenCalledTimes(1);
    expect(lower).not.toHaveBeenCalled();

    top.unmount();
    pressEscape();
    expect(lower).toHaveBeenCalledTimes(1);
  });

  it('keeps the page-level Escape hotkey from firing underneath', () => {
    // The Calendar and Contacts pages close their own popups and panes on
    // Escape; with a dialog open over them, that must not happen too.
    const page = vi.fn();
    const dialog = vi.fn();
    renderHook(() => useHotkey('Escape', page, { skipWhenEditable: false }));
    const open = renderHook(() => useEscapeToClose(dialog));

    pressEscape();
    expect(dialog).toHaveBeenCalledTimes(1);
    expect(page).not.toHaveBeenCalled();

    open.unmount();
    pressEscape();
    expect(page).toHaveBeenCalledTimes(1);
  });

  it('does nothing while disabled, without falling through to what is below', () => {
    // A dialog mid-save cannot be dismissed, and Escape must not reach the
    // dialog or page behind it either.
    const lower = vi.fn();
    const busy = vi.fn();
    renderHook(() => useEscapeToClose(lower));
    const top = renderHook(({ enabled }) => useEscapeToClose(busy, enabled), {
      initialProps: { enabled: false },
    });

    pressEscape();
    expect(busy).not.toHaveBeenCalled();
    expect(lower).not.toHaveBeenCalled();

    top.rerender({ enabled: true });
    pressEscape();
    expect(busy).toHaveBeenCalledTimes(1);
  });

  it('calls the latest handler without re-registering', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ fn }) => useEscapeToClose(fn), {
      initialProps: { fn: first },
    });
    rerender({ fn: second });
    pressEscape();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
