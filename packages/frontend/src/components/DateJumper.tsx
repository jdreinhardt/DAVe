import { useCallback, useRef, useState } from 'react';
import { CalendarSearch } from 'lucide-react';
import { cn } from '../lib/utils';
import { localDateStr } from '../lib/calendarLayers';
import { useIsMobile } from '../hooks/useIsMobile';
import { CalendarPopover } from './DatePicker';

/**
 * Jump-to-date: a toolbar button that opens a date picker.
 *
 * On desktop that is our own month grid (see DatePicker), so it starts the
 * week on the user's chosen day like every other picker in the app. Phones use
 * the browser's picker: a visually hidden `<input type="date">` driven by
 * `showPicker()` — rendering a bare one would put a full date field in the
 * toolbar, far wider than the affordance deserves. `showPicker()` throws when
 * it isn't allowed (older browsers, or a call outside a user gesture), so we
 * fall back to focusing the input, which opens the picker on most platforms.
 *
 * Split into a hook and a button because FullCalendar's `headerToolbar` renders
 * its own buttons: the calendar's desktop toolbar needs the picker and the open
 * callback without our markup, while everywhere else wants the whole control.
 */
export function useDateJumper(onPick: (date: string) => void) {
  const isMobile = useIsMobile();
  const inputRef = useRef<HTMLInputElement>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  // Local today, not toISOString(): that is UTC's date, a day off in the evening
  // east of UTC.
  const [value, setValue] = useState(() => localDateStr(new Date()));
  const [popoverOpen, setPopoverOpen] = useState(false);

  /**
   * `anchor` is the button that was clicked. The desktop popover sits under it;
   * the browser anchors its picker to the input instead, and `sr-only` is
   * `position: absolute`, so an input rendered away from its trigger drops the
   * popup wherever that lands — callers whose button lives elsewhere in the DOM
   * (FullCalendar owns its toolbar buttons) have the input parked over it first.
   */
  const open = useCallback(
    (anchor?: HTMLElement | null) => {
      if (!isMobile) {
        anchorRef.current = anchor ?? null;
        setPopoverOpen((o) => !o);
        return;
      }

      const el = inputRef.current;
      if (!el) return;

      if (anchor) {
        const rect = anchor.getBoundingClientRect();
        // Fixed, so the rect's viewport coordinates can be used directly rather than
        // being resolved against whichever ancestor happens to be positioned.
        el.style.position = 'fixed';
        el.style.left = `${rect.left}px`;
        el.style.top = `${rect.top}px`;
        el.style.width = `${rect.width}px`;
        el.style.height = `${rect.height}px`;
      }

      try {
        el.showPicker();
      } catch {
        el.focus();
      }
    },
    [isMobile],
  );

  const pick = (date: string) => {
    setValue(date);
    onPick(date);
  };

  const input = isMobile ? (
    <input
      ref={inputRef}
      type="date"
      value={value}
      onChange={(e) => {
        if (e.target.value) pick(e.target.value);
      }}
      className="sr-only"
      tabIndex={-1}
      aria-hidden="true"
    />
  ) : popoverOpen ? (
    <CalendarPopover
      anchorRef={anchorRef}
      value={value}
      label="Jump to date"
      onSelect={(d) => {
        setPopoverOpen(false);
        pick(d);
        anchorRef.current?.focus();
      }}
      onClose={(refocus) => {
        setPopoverOpen(false);
        if (refocus) anchorRef.current?.focus();
      }}
    />
  ) : null;

  return { open, input };
}

/** The icon button and its picker, ready to drop into a toolbar. */
export default function DateJumpButton({
  onPick,
  className,
}: {
  onPick: (date: string) => void;
  className?: string;
}) {
  const { open, input } = useDateJumper(onPick);

  return (
    <div className="relative shrink-0">
      {input}
      <button
        type="button"
        // Anchor the desktop popover here; the mobile input is this button's
        // sibling, so the browser's picker lands correctly without moving it.
        onClick={(e) => open(e.currentTarget)}
        title="Jump to date"
        aria-label="Jump to date"
        className={cn(
          'flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-2 py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground transition-colors',
          className,
        )}
      >
        <CalendarSearch className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
