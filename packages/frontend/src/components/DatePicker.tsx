import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '../lib/utils';
import { useIsMobile } from '../hooks/useIsMobile';
import { useDateFormat } from '../hooks/useDateFormat';
import { addDaysToDateStr, localDateStr } from '../lib/calendarLayers';
import {
  addMonthsToDateStr,
  dateTextPlaceholder,
  formatDateText,
  formatDayNumber,
  formatLongDate,
  formatTimeText,
  monthGrid,
  monthNames,
  parseDateText,
  parseTimeText,
  startOfWeek,
  timeOptions,
  weekdayLabels,
} from '../lib/dateFormat';
import type { DateFormat } from '../lib/dateFormat';

/**
 * Date and date-time fields that follow the week-start and clock settings.
 *
 * Native date inputs take both from the browser and OS, and no page can tell
 * them otherwise, so on desktop these render their own field: a text input that
 * reads dates typed in the locale's order, a month grid starting on the chosen
 * day, and a time field on the chosen clock. Phones keep the native inputs,
 * whose OS pickers are far better on a touch screen than anything we'd build.
 *
 * Values are the native inputs' formats ('YYYY-MM-DD', 'YYYY-MM-DDTHH:mm', ''
 * for none), so a call site swaps `<input type="date">` for `<DateInput>`
 * without converting anything.
 */

interface FieldProps {
  value: string;
  onChange: (value: string) => void;
  /** Earliest selectable date, 'YYYY-MM-DD' (a date-time's date part is used). */
  min?: string;
  required?: boolean;
  className?: string;
  id?: string;
  'aria-label'?: string;
}

/** A timed value's default time when only a date has been chosen. */
const DEFAULT_TIME = '09:00';

// Above every modal (the highest in use is z-[70]).
const FLOATING_Z = 'z-[100]';

const FIELD_CLASS =
  'flex items-center gap-1.5 focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-0';
const BARE_INPUT_CLASS =
  'min-w-0 bg-transparent outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed';

function todayStr(): string {
  return localDateStr(new Date());
}

// ── Floating layer ────────────────────────────────────────────────────────────

/**
 * Places `popRef` under `anchorRef` (above it when there's no room below),
 * kept on screen. Writes the position straight to the element before paint
 * rather than through state, so the popover never renders at a wrong spot.
 * Fixed and portalled, so a modal's `overflow: auto` can't clip it.
 */
function useAnchoredPosition(
  anchorRef: RefObject<HTMLElement | null>,
  popRef: RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    const place = () => {
      const anchor = anchorRef.current;
      const pop = popRef.current;
      if (!anchor || !pop) return;
      const r = anchor.getBoundingClientRect();
      const gap = 4;
      const margin = 8;
      let top = r.bottom + gap;
      if (
        top + pop.offsetHeight > window.innerHeight - margin &&
        r.top - gap - pop.offsetHeight >= margin
      ) {
        top = r.top - gap - pop.offsetHeight;
      }
      const left = Math.max(margin, Math.min(r.left, window.innerWidth - pop.offsetWidth - margin));
      pop.style.top = `${top}px`;
      pop.style.left = `${left}px`;
      pop.style.visibility = 'visible';
    };
    place();
    window.addEventListener('resize', place);
    // Capture: a scroll in any container (the modal body) moves the anchor.
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchorRef, popRef]);
}

/** Calls `onOutside` for a pointer press outside every element in `refs`. */
function useOutsidePress(refs: RefObject<HTMLElement | null>[], onOutside: () => void) {
  const handle = useEffectEvent((e: PointerEvent) => {
    const target = e.target as Node;
    if (refs.some((r) => r.current?.contains(target))) return;
    onOutside();
  });
  useEffect(() => {
    document.addEventListener('pointerdown', handle, true);
    return () => document.removeEventListener('pointerdown', handle, true);
  }, []);
}

/**
 * Keeps the popover's events to itself. It is portalled to <body>, but React
 * still bubbles its events through the component tree, into whatever form or
 * modal the field sits in; a key or click meant for the picker must not
 * submit, close or select anything there.
 */
function stopBubbling(e: React.SyntheticEvent) {
  e.stopPropagation();
}

// ── Month grid ────────────────────────────────────────────────────────────────

export interface CalendarPopoverProps {
  /** The element to sit under. */
  anchorRef: RefObject<HTMLElement | null>;
  /** Selected date, 'YYYY-MM-DD' or ''. */
  value: string;
  min?: string;
  onSelect: (date: string) => void;
  /** `refocus`: return focus to the field (Escape) rather than leave it where the user moved it. */
  onClose: (refocus: boolean) => void;
  /** Offer a Clear button; omit for a required field. */
  onClear?: () => void;
  label?: string;
}

export function CalendarPopover({
  anchorRef,
  value,
  min,
  onSelect,
  onClose,
  onClear,
  label = 'Choose date',
}: CalendarPopoverProps) {
  const fmt = useDateFormat();
  const popRef = useRef<HTMLDivElement>(null);
  const today = todayStr();
  const [focused, setFocused] = useState(() => value || (min && today < min ? min : today));
  // Move DOM focus to the focused day only after keyboard navigation or on open,
  // not when the month buttons or menus change it (focus stays on those).
  const [focusDay, setFocusDay] = useState(true);

  const month = focused.substring(0, 7);
  const weeks = useMemo(() => monthGrid(`${month}-01`, fmt.firstDay), [month, fmt.firstDay]);
  const weekdays = useMemo(
    () => weekdayLabels(fmt.locale, fmt.firstDay),
    [fmt.locale, fmt.firstDay],
  );
  const months = useMemo(() => monthNames(fmt.locale), [fmt.locale]);
  const year = Number(focused.substring(0, 4));
  const years = useMemo(() => {
    // Far enough back for birthdays, far enough ahead for planning.
    const thisYear = Number(today.substring(0, 4));
    const from = Math.min(1900, year);
    const to = Math.max(thisYear + 50, year);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  }, [today, year]);

  useAnchoredPosition(anchorRef, popRef);
  useOutsidePress([popRef, anchorRef], () => onClose(false));

  useEffect(() => {
    if (!focusDay) return;
    popRef.current?.querySelector<HTMLButtonElement>(`button[data-date="${focused}"]`)?.focus();
  }, [focused, focusDay]);

  const go = (date: string, moveFocus: boolean) => {
    setFocusDay(moveFocus);
    setFocused(date);
  };

  const isDisabled = (d: string) => (min ? d < min.substring(0, 10) : false);

  const onGridKeyDown = (e: React.KeyboardEvent) => {
    let next: string;
    switch (e.key) {
      case 'ArrowLeft':
        next = addDaysToDateStr(focused, -1);
        break;
      case 'ArrowRight':
        next = addDaysToDateStr(focused, 1);
        break;
      case 'ArrowUp':
        next = addDaysToDateStr(focused, -7);
        break;
      case 'ArrowDown':
        next = addDaysToDateStr(focused, 7);
        break;
      case 'Home':
        next = startOfWeek(focused, fmt.firstDay);
        break;
      case 'End':
        next = addDaysToDateStr(startOfWeek(focused, fmt.firstDay), 6);
        break;
      case 'PageUp':
        next = addMonthsToDateStr(focused, e.shiftKey ? -12 : -1);
        break;
      case 'PageDown':
        next = addMonthsToDateStr(focused, e.shiftKey ? 12 : 1);
        break;
      default:
        return;
    }
    e.preventDefault();
    go(next, true);
  };

  const navBtn =
    'flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground';
  const menu =
    'rounded-md border border-input bg-background px-1 py-0.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring';

  return createPortal(
    <div
      ref={popRef}
      role="dialog"
      aria-label={label}
      // Focusable, so a click on the popover's padding keeps focus inside it.
      tabIndex={-1}
      style={{ visibility: 'hidden' }}
      className={cn(
        'fixed left-0 top-0 w-max rounded-lg border border-border bg-card p-3 text-card-foreground shadow-lg outline-none',
        FLOATING_Z,
      )}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose(true);
        }
      }}
      onClick={stopBubbling}
      onPointerDown={stopBubbling}
    >
      <div className="mb-2 flex items-center gap-1">
        <button
          type="button"
          className={navBtn}
          aria-label="Previous month"
          onClick={() => go(addMonthsToDateStr(focused, -1), false)}
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <select
          aria-label="Month"
          className={cn(menu, 'flex-1')}
          value={Number(month.substring(5, 7)) - 1}
          onChange={(e) =>
            go(
              addMonthsToDateStr(
                focused,
                Number(e.target.value) - (Number(month.substring(5, 7)) - 1),
              ),
              false,
            )
          }
        >
          {months.map((name, i) => (
            <option key={name} value={i}>
              {name}
            </option>
          ))}
        </select>
        <YearMenu
          year={year}
          years={years}
          className={menu}
          onChange={(y) => go(addMonthsToDateStr(focused, (y - year) * 12), false)}
        />
        <button
          type="button"
          className={navBtn}
          aria-label="Next month"
          onClick={() => go(addMonthsToDateStr(focused, 1), false)}
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      <table
        role="grid"
        aria-label={`${months[Number(month.substring(5, 7)) - 1]} ${year}`}
        className="border-collapse"
        onKeyDown={onGridKeyDown}
      >
        <thead>
          <tr>
            {weekdays.map((d) => (
              <th
                key={d.long}
                scope="col"
                aria-label={d.long}
                className="h-7 w-9 text-center text-xs font-medium text-muted-foreground"
              >
                {d.short}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((d) => {
                const selected = d === value;
                const disabled = isDisabled(d);
                const outside = d.substring(0, 7) !== month;
                return (
                  <td
                    key={d}
                    role="gridcell"
                    aria-selected={selected}
                    className="p-0.5 text-center"
                  >
                    <button
                      type="button"
                      data-date={d}
                      tabIndex={d === focused ? 0 : -1}
                      aria-label={formatLongDate(d, fmt.locale)}
                      aria-current={d === today ? 'date' : undefined}
                      // aria-disabled rather than disabled: keyboard navigation
                      // must still be able to land on (and move past) the day.
                      aria-disabled={disabled || undefined}
                      onClick={() => !disabled && onSelect(d)}
                      onFocus={() => d !== focused && go(d, false)}
                      className={cn(
                        'h-8 w-8 rounded-md text-sm tabular-nums transition-colors',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        selected
                          ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                          : 'hover:bg-muted',
                        !selected && outside && 'text-muted-foreground/60',
                        !selected && d === today && 'border border-primary/60 font-semibold',
                        disabled && 'cursor-not-allowed opacity-40 hover:bg-transparent',
                      )}
                    >
                      {formatDayNumber(d, fmt.locale)}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-2 flex justify-between gap-2 border-t border-border pt-2">
        <button
          type="button"
          className="rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-muted disabled:opacity-40"
          disabled={isDisabled(today)}
          onClick={() => onSelect(today)}
        >
          Today
        </button>
        {onClear && (
          <button
            type="button"
            className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={onClear}
          >
            Clear
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}

/**
 * The year menu: a button and a short scrolling list, centred on the current
 * year. Not a native <select>: browsers size a select's list to the window, and
 * a century and a half of years fills it top to bottom. Rendered inside the
 * popover rather than portalled, so a click in the list is a click in the picker.
 *
 * Keys follow the select-only combobox pattern: arrows, Page Up/Down by a
 * decade, Home/End, Enter or Space to pick, Escape to close the list (and only
 * the list). Typing digits jumps to the first year that starts with them, so
 * "1985" gets there from anywhere.
 */
function YearMenu({
  year,
  years,
  onChange,
  className,
}: {
  year: number;
  years: number[];
  onChange: (year: number) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const optionId = (i: number) => `${listId}-y${i}`;
  const scrollBlockRef = useRef<ScrollLogicalPosition>('center');
  const typedRef = useRef({ text: '', at: 0 });

  const openList = () => {
    scrollBlockRef.current = 'center';
    setActive(Math.max(0, years.indexOf(year)));
    setOpen(true);
  };

  const pick = (i: number) => {
    setOpen(false);
    const y = years[i];
    if (y !== undefined && y !== year) onChange(y);
  };

  useEffect(() => {
    if (open) {
      document
        .getElementById(optionId(active))
        ?.scrollIntoView?.({ block: scrollBlockRef.current });
      scrollBlockRef.current = 'nearest';
    }
    // optionId is derived from the stable useId value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const last = years.length - 1;
    if (/^\d$/.test(e.key)) {
      // Typeahead: digits typed within a second build up a year.
      e.preventDefault();
      const now = Date.now();
      const typed = now - typedRef.current.at < 1000 ? typedRef.current.text + e.key : e.key;
      typedRef.current = { text: typed, at: now };
      const match = years.findIndex((y) => String(y).startsWith(typed));
      if (match >= 0) {
        if (!open) {
          scrollBlockRef.current = 'center';
          setOpen(true);
        }
        setActive(match);
      }
      return;
    }
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        openList();
      }
      return;
    }
    const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 };
    if (e.key in step) {
      e.preventDefault();
      setActive((a) => Math.max(0, Math.min(last, a + step[e.key]!)));
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      setActive(e.key === 'Home' ? 0 : last);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(active);
    } else if (e.key === 'Escape') {
      // Close the list, not the picker.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        role="combobox"
        aria-label="Year"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? optionId(active) : undefined}
        onClick={() => (open ? setOpen(false) : openList())}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        // Space activates a button on key-up; onKeyDown already handled it.
        onKeyUp={(e) => e.key === ' ' && e.preventDefault()}
        className={cn(className, 'flex items-center gap-0.5 tabular-nums')}
      >
        {year}
        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 opacity-60" />
      </button>
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Year"
          className="absolute right-0 top-full z-10 mt-1 max-h-56 w-20 overflow-y-auto rounded-md border border-border bg-card py-1 text-sm text-card-foreground shadow-lg"
          // Keep focus on the button: the list is driven from there.
          onMouseDown={(e) => e.preventDefault()}
        >
          {years.map((y, i) => (
            <li
              key={y}
              id={optionId(i)}
              role="option"
              aria-selected={y === year}
              onClick={() => pick(i)}
              onMouseEnter={() => setActive(i)}
              className={cn(
                'cursor-pointer px-3 py-1 text-center tabular-nums',
                i === active && 'bg-muted',
                y === year && 'font-semibold text-primary',
              )}
            >
              {y}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Date field ────────────────────────────────────────────────────────────────

/**
 * The typed date plus its calendar button, without the field border (shared by
 * the date and date-time fields). Typing commits on blur or Enter; text that
 * isn't a date puts the last value back.
 */
function DatePart({
  value,
  onChange,
  min,
  required,
  id,
  ariaLabel,
  anchorRef,
  fmt,
  withTime = false,
}: {
  value: string;
  onChange: (date: string) => void;
  min?: string;
  required?: boolean;
  id?: string;
  ariaLabel?: string;
  anchorRef: RefObject<HTMLElement | null>;
  fmt: DateFormat;
  /** Next to a time: keep a fixed width so the time takes the rest, not the date. */
  withTime?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const text = draft ?? formatDateText(value, fmt.locale);

  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const typed = draft.trim();
    if (typed === '') {
      if (!required) onChange('');
      return;
    }
    const fallbackYear = Number((value || todayStr()).substring(0, 4));
    const parsed = parseDateText(typed, fmt.locale, fallbackYear);
    if (parsed && parsed !== value) onChange(parsed);
  };

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  return (
    <>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-label={ariaLabel}
        placeholder={dateTextPlaceholder(fmt.locale)}
        value={text}
        required={required}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            // Commit rather than submit: a form submitted now would read the
            // value from before the edit.
            e.preventDefault();
            commit();
          } else if (e.key === 'ArrowDown' && e.altKey) {
            e.preventDefault();
            commit();
            setOpen(true);
          }
        }}
        className={cn(
          BARE_INPUT_CLASS,
          // A numeric date is ten characters ("12/22/2026"); ch is a digit's width.
          withTime ? 'w-[10.5ch] shrink-0 tabular-nums' : 'flex-1 tabular-nums',
        )}
      />
      <button
        ref={buttonRef}
        type="button"
        aria-label={ariaLabel ? `Choose ${ariaLabel.toLowerCase()} date` : 'Choose date'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          commit();
          setOpen((o) => !o);
        }}
        className="shrink-0 rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CalendarDays className="h-4 w-4" />
      </button>
      {open && (
        <CalendarPopover
          anchorRef={anchorRef}
          value={value}
          min={min}
          label={ariaLabel ? `Choose ${ariaLabel.toLowerCase()} date` : undefined}
          onSelect={(d) => {
            onChange(d);
            close(true);
          }}
          onClear={
            required
              ? undefined
              : () => {
                  onChange('');
                  close(true);
                }
          }
          onClose={close}
        />
      )}
    </>
  );
}

function DesktopDateInput({
  value,
  onChange,
  min,
  required,
  className,
  id,
  'aria-label': ariaLabel,
}: FieldProps) {
  const fmt = useDateFormat();
  const fieldRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={fieldRef} className={cn(FIELD_CLASS, className)}>
      <DatePart
        value={value}
        onChange={onChange}
        min={min}
        required={required}
        id={id}
        ariaLabel={ariaLabel}
        anchorRef={fieldRef}
        fmt={fmt}
      />
    </div>
  );
}

/** A date field: `<input type="date">` on phones, the settings-aware picker elsewhere. */
export function DateInput(props: FieldProps) {
  const isMobile = useIsMobile();
  if (!isMobile) return <DesktopDateInput {...props} />;
  const { value, onChange, min, required, className, id } = props;
  return (
    <input
      type="date"
      id={id}
      aria-label={props['aria-label']}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      min={min?.substring(0, 10)}
      required={required}
      className={className}
    />
  );
}

// ── Time field ────────────────────────────────────────────────────────────────

const TIME_STEPS = timeOptions(30);

/**
 * A typed time with a list of half-hours to pick from (a combobox). Typing
 * commits on blur or Enter; text that isn't a time puts the last value back.
 */
function TimePart({
  value,
  onChange,
  ariaLabel,
  fmt,
}: {
  value: string;
  onChange: (time: string) => void;
  ariaLabel?: string;
  fmt: DateFormat;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const optionId = (i: number) => `${listId}-opt-${i}`;
  const text = draft ?? formatTimeText(value, fmt);

  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const parsed = parseTimeText(draft, fmt.hour12, value);
    if (parsed && parsed !== value) onChange(parsed);
  };

  // Centre the current time when the list opens; follow the highlight after.
  const scrollBlockRef = useRef<ScrollLogicalPosition>('center');

  const openList = () => {
    scrollBlockRef.current = 'center';
    // Highlight the step at or just before the current time.
    const [h, m] = (value || DEFAULT_TIME).split(':').map(Number);
    setActive(Math.floor(((h ?? 0) * 60 + (m ?? 0)) / 30));
    setOpen(true);
  };

  const pick = (i: number) => {
    setDraft(null);
    setOpen(false);
    const t = TIME_STEPS[i];
    if (t && t !== value) onChange(t);
  };

  useEffect(() => {
    if (open && active >= 0) {
      document
        .getElementById(optionId(active))
        ?.scrollIntoView?.({ block: scrollBlockRef.current });
      scrollBlockRef.current = 'nearest';
    }
    // optionId is derived from the stable useId value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active]);

  return (
    <>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        autoComplete="off"
        aria-label={ariaLabel ? `${ariaLabel} time` : 'Time'}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="none"
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        placeholder={fmt.hour12 ? 'h:mm' : 'hh:mm'}
        value={text}
        onChange={(e) => {
          setDraft(e.target.value);
          setOpen(false);
        }}
        onClick={() => (open ? setOpen(false) : openList())}
        onBlur={() => {
          commit();
          setOpen(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) {
              commit();
              openList();
              return;
            }
            setDraft(null);
            setActive((a) =>
              Math.max(0, Math.min(TIME_STEPS.length - 1, a + (e.key === 'ArrowDown' ? 1 : -1))),
            );
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (open && draft === null && active >= 0) pick(active);
            else {
              commit();
              setOpen(false);
            }
          } else if (e.key === 'Escape' && open) {
            // Close the list, not the modal the field is in.
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
        className={cn(BARE_INPUT_CLASS, 'w-full flex-1 tabular-nums')}
      />
      {open && (
        <TimeList
          anchorRef={inputRef}
          listRef={listRef}
          id={listId}
          label={ariaLabel ? `${ariaLabel} time` : 'Time'}
          options={TIME_STEPS.map((t, i) => ({
            id: optionId(i),
            label: formatTimeText(t, fmt),
            selected: t === value,
          }))}
          active={active}
          onPick={pick}
          onHover={setActive}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function TimeList({
  anchorRef,
  listRef,
  id,
  label,
  options,
  active,
  onPick,
  onHover,
  onClose,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  listRef: RefObject<HTMLUListElement | null>;
  id: string;
  label: string;
  options: { id: string; label: string; selected: boolean }[];
  active: number;
  onPick: (i: number) => void;
  onHover: (i: number) => void;
  onClose: () => void;
}) {
  useAnchoredPosition(anchorRef, listRef);
  useOutsidePress([listRef, anchorRef], onClose);
  return createPortal(
    <ul
      ref={listRef}
      id={id}
      role="listbox"
      aria-label={label}
      style={{ visibility: 'hidden' }}
      className={cn(
        'fixed left-0 top-0 max-h-56 w-32 overflow-y-auto rounded-md border border-border bg-card py-1 text-sm text-card-foreground shadow-lg',
        FLOATING_Z,
      )}
      onClick={stopBubbling}
      // Keep focus in the input: the list is driven from there.
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {options.map((o, i) => (
        <li
          key={o.id}
          id={o.id}
          role="option"
          aria-selected={o.selected}
          onClick={() => onPick(i)}
          onMouseEnter={() => onHover(i)}
          className={cn(
            'cursor-pointer px-3 py-1 tabular-nums',
            i === active && 'bg-muted',
            o.selected && 'font-semibold text-primary',
          )}
        >
          {o.label}
        </li>
      ))}
    </ul>,
    document.body,
  );
}

// ── Date-time field ───────────────────────────────────────────────────────────

function DesktopDateTimeInput({
  value,
  onChange,
  min,
  required,
  className,
  id,
  'aria-label': ariaLabel,
}: FieldProps) {
  const fmt = useDateFormat();
  const fieldRef = useRef<HTMLDivElement>(null);
  const date = value.substring(0, 10);
  const time = value.substring(11, 16);

  return (
    <div ref={fieldRef} className={cn(FIELD_CLASS, className)}>
      <DatePart
        value={date}
        onChange={(d) => onChange(d ? `${d}T${time || DEFAULT_TIME}` : '')}
        min={min}
        required={required}
        id={id}
        ariaLabel={ariaLabel}
        anchorRef={fieldRef}
        fmt={fmt}
        withTime
      />
      <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />
      <TimePart
        value={time}
        // A time on its own lands on today; there's no clearing the time alone,
        // as a datetime-local has none either.
        onChange={(t) => onChange(`${date || todayStr()}T${t}`)}
        ariaLabel={ariaLabel}
        fmt={fmt}
      />
    </div>
  );
}

/** A date-time field: `<input type="datetime-local">` on phones, the settings-aware picker elsewhere. */
export function DateTimeInput(props: FieldProps) {
  const isMobile = useIsMobile();
  if (!isMobile) return <DesktopDateTimeInput {...props} />;
  const { value, onChange, min, required, className, id } = props;
  return (
    <input
      type="datetime-local"
      id={id}
      aria-label={props['aria-label']}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      min={min}
      required={required}
      className={className}
    />
  );
}
