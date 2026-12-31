import { useCallback, useEffect, useRef, useState } from 'react';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastState {
  msg: string;
  action?: ToastAction;
}

/**
 * A page's transient status message. A new message replaces the current one and
 * restarts the timer, so an earlier message's timer can't cut a later one short.
 */
export function useToast(durationMs = 4000) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback(
    (msg: string, action?: ToastAction) => {
      setToast({ msg, action });
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setToast(null), durationMs);
    },
    [durationMs],
  );
  const dismiss = useCallback(() => setToast(null), []);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  return { toast, showToast, dismiss };
}

/** The toast the views share: bottom centre, above the mobile bottom nav. */
export function Toast({ toast, onDismiss }: { toast: ToastState | null; onDismiss: () => void }) {
  if (!toast) return null;
  return (
    <div
      role="status"
      className="fixed bottom-20 md:bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 rounded-lg bg-foreground text-background text-xs px-4 py-2 shadow-lg"
    >
      <span>{toast.msg}</span>
      {toast.action && (
        <button
          onClick={() => {
            toast.action!.onClick();
            onDismiss();
          }}
          className="font-medium underline hover:no-underline shrink-0"
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );
}
