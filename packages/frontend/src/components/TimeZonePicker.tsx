import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import { cn } from '../lib/utils';
import { useIsMobile } from '../hooks/useIsMobile';
import { listTimeZones, zoneLabel, zoneOffsetLabel } from '../lib/timeZone';
import { FLOATING_Z, stopBubbling, useAnchoredPosition, useOutsidePress } from './floating';

interface TimeZonePickerProps {
  /** An IANA zone name. */
  value: string;
  onChange: (zone: string) => void;
  ariaLabel?: string;
  className?: string;
  id?: string;
}

/** Text a search matches against: spaces for underscores, any case. */
function searchKey(zone: string): string {
  return zoneLabel(zone).toLowerCase();
}

/**
 * Picks an IANA time zone. There are some four hundred, too many for a plain
 * menu, so on desktop it is a combobox: type part of a name ("tokyo", "new y")
 * to narrow the list. Phones get the native select, whose wheel handles a long
 * list well.
 */
export function TimeZonePicker(props: TimeZonePickerProps) {
  const isMobile = useIsMobile();
  return isMobile ? <NativeTimeZoneSelect {...props} /> : <TimeZoneCombobox {...props} />;
}

function NativeTimeZoneSelect({ value, onChange, ariaLabel, className, id }: TimeZonePickerProps) {
  const zones = listTimeZones();
  return (
    <select
      id={id}
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={className}
    >
      {!zones.includes(value) && <option value={value}>{zoneLabel(value)}</option>}
      {zones.map((z) => (
        <option key={z} value={z}>
          {zoneLabel(z)}
        </option>
      ))}
    </select>
  );
}

function TimeZoneCombobox({ value, onChange, ariaLabel, className, id }: TimeZonePickerProps) {
  const [query, setQuery] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const optionId = (i: number) => `${listId}-opt-${i}`;

  const zones = listTimeZones();
  const matches = useMemo(() => {
    const q = (query ?? '').trim().toLowerCase().replace(/_/g, ' ');
    if (!q) return zones;
    // Names with a word starting with the query ("to" → Asia/Tokyo, America/Toronto)
    // ahead of those that only contain it (Africa/Freetown). Each group stays sorted.
    const leading: string[] = [];
    const inner: string[] = [];
    for (const z of zones) {
      const key = searchKey(z);
      if (!key.includes(q)) continue;
      // A match at the start of a word: after the start, a slash, a space or a hyphen.
      if ((' ' + key.replace(/[/-]/g, ' ')).includes(' ' + q)) leading.push(z);
      else inner.push(z);
    }
    return [...leading, ...inner];
  }, [zones, query]);

  // Offsets are computed when the list opens rather than once at load: they
  // change with DST, and the app can stay open across a transition.
  const offsets = useMemo(
    () => (open ? new Map(zones.map((z) => [z, zoneOffsetLabel(z)])) : null),
    [open, zones],
  );

  // Centre the current zone when the list opens; follow the highlight after.
  const scrollBlockRef = useRef<ScrollLogicalPosition>('center');

  const openList = () => {
    scrollBlockRef.current = 'center';
    setActive(Math.max(0, matches.indexOf(value)));
    setOpen(true);
  };

  const close = () => {
    setQuery(null);
    setOpen(false);
  };

  const pick = (zone: string | undefined) => {
    close();
    if (zone && zone !== value) onChange(zone);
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
    <div
      className={cn(
        'flex items-center gap-1.5 focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-0',
        className,
      )}
    >
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        aria-label={ariaLabel ?? 'Time zone'}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        placeholder="Search time zones"
        value={query ?? zoneLabel(value)}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onClick={() => (open ? close() : openList())}
        // Text that wasn't picked from the list is dropped: the value is always a real zone.
        onBlur={close}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) {
              openList();
              return;
            }
            setActive((a) =>
              Math.max(0, Math.min(matches.length - 1, a + (e.key === 'ArrowDown' ? 1 : -1))),
            );
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (open && active >= 0) pick(matches[active]);
          } else if (e.key === 'Escape' && (open || query !== null)) {
            // Close the list, not the modal the field is in.
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
        className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
      />
      <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
      {open && (
        <ZoneList
          anchorRef={inputRef}
          listRef={listRef}
          id={listId}
          label={ariaLabel ?? 'Time zone'}
          zones={matches}
          offsets={offsets}
          value={value}
          active={active}
          optionId={optionId}
          onPick={(i) => pick(matches[i])}
          onHover={setActive}
          onClose={close}
        />
      )}
    </div>
  );
}

function ZoneList({
  anchorRef,
  listRef,
  id,
  label,
  zones,
  offsets,
  value,
  active,
  optionId,
  onPick,
  onHover,
  onClose,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  listRef: RefObject<HTMLUListElement | null>;
  id: string;
  label: string;
  zones: string[];
  offsets: Map<string, string> | null;
  value: string;
  active: number;
  optionId: (i: number) => string;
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
        'fixed left-0 top-0 max-h-64 w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-md border border-border bg-card py-1 text-sm text-card-foreground shadow-lg',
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
      {zones.length === 0 && (
        <li className="px-3 py-1 text-muted-foreground" aria-disabled>
          No matching time zones
        </li>
      )}
      {zones.map((z, i) => (
        <li
          key={z}
          id={optionId(i)}
          role="option"
          aria-selected={z === value}
          onClick={() => onPick(i)}
          onMouseEnter={() => onHover(i)}
          className={cn(
            'flex cursor-pointer items-baseline justify-between gap-3 px-3 py-1',
            i === active && 'bg-muted',
            z === value && 'font-semibold text-primary',
          )}
        >
          <span className="truncate">{zoneLabel(z)}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {offsets?.get(z)}
          </span>
        </li>
      ))}
    </ul>,
    document.body,
  );
}
