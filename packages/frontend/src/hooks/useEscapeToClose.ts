import { useEffect, useRef } from 'react';

// Dialogs currently listening, oldest first. Dialogs mount in the order they
// open, so the last entry is the one on top.
const stack: { current: () => void }[] = [];

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.isComposing) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const top = stack[stack.length - 1];
  if (!top) return;
  // One Escape closes one layer. Stopping here keeps the page underneath (and
  // any dialog below this one) from also reacting to the same keypress.
  e.stopPropagation();
  e.preventDefault();
  top.current();
}

/**
 * Close a modal dialog on Escape, the same as its Cancel button.
 *
 * Only the topmost open dialog reacts. The listener sits in the capture phase
 * so it runs before the page-level `useHotkey('Escape', …)` handlers, which
 * would otherwise close something underneath as well.
 *
 * Pass `enabled: false` while the dialog must not be dismissed (a save or
 * delete in flight). It still holds its place on top, so Escape does nothing
 * rather than falling through to whatever is below.
 */
export function useEscapeToClose(onClose: () => void, enabled = true): void {
  const ref = useRef(onClose);
  ref.current = enabled ? onClose : () => {};

  useEffect(() => {
    const entry = { get current() { return ref.current; } };
    if (stack.length === 0) document.addEventListener('keydown', onKeyDown, true);
    stack.push(entry);
    return () => {
      stack.splice(stack.indexOf(entry), 1);
      if (stack.length === 0) document.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);
}

/**
 * The same behavior for dialogs written inline in a page's JSX, where there is
 * no component of their own to call the hook from. Render it inside the dialog.
 */
export function EscapeToClose({ onClose, enabled = true }: { onClose: () => void; enabled?: boolean }): null {
  useEscapeToClose(onClose, enabled);
  return null;
}
