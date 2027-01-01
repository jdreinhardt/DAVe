import { useLayoutEffect, useRef, useState } from 'react';
import type { RailEntry } from '../lib/contactList';
import { cn } from '../lib/utils';

// Height a letter needs to stay legible; below it, letters are skipped.
const LETTER_PX = 14;

/**
 * The letters that fit in `slots`, in order. Letters in use come first, so none
 * of them is skipped to make room; empty letters fill what's left, evenly spaced.
 * If even the letters in use don't fit, every so many of them. Dragging along the
 * strip still reaches every letter.
 */
export function fitLetters(entries: RailEntry[], slots: number): RailEntry[] {
  if (entries.length <= slots) return entries;
  const present = entries.filter((e) => e.present);
  if (present.length >= slots) {
    const step = Math.ceil(present.length / Math.max(1, slots));
    return present.filter((_, i) => i % step === 0);
  }
  const absent = entries.filter((e) => !e.present);
  const room = slots - present.length;
  const step = Math.ceil(absent.length / Math.max(1, room));
  const keep = new Set([...present, ...absent.filter((_, i) => i % step === 0)]);
  return entries.filter((e) => keep.has(e));
}

/**
 * An A–Z strip beside a list: press a letter, or drag along the strip, to jump to it.
 * One tab stop; the arrow keys move along it (and jump), as in a toolbar.
 */
export default function AlphabetRail({
  entries,
  onJump,
}: {
  entries: RailEntry[];
  onJump: (target: string) => void;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const lastRef = useRef<string | null>(null);
  const [height, setHeight] = useState(0);
  const [focusIdx, setFocusIdx] = useState(0);
  // The letter under a dragging pointer, shown large beside the strip.
  const [scrub, setScrub] = useState<{ letter: string; y: number } | null>(null);

  useLayoutEffect(() => {
    const el = railRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const shown = fitLetters(entries, height ? Math.floor(height / LETTER_PX) : entries.length);
  const focus = Math.min(focusIdx, shown.length - 1);

  const jump = (entry: RailEntry) => {
    if (lastRef.current === entry.letter) return;
    lastRef.current = entry.letter;
    onJump(entry.target);
  };

  const jumpAt = (clientY: number) => {
    const rect = railRef.current!.getBoundingClientRect();
    const frac = Math.min(0.999, Math.max(0, (clientY - rect.top) / rect.height));
    const entry = entries[Math.floor(frac * entries.length)]!;
    jump(entry);
    setScrub({ letter: entry.letter, y: clientY - rect.top });
  };

  const moveFocus = (to: number) => {
    const i = Math.max(0, Math.min(shown.length - 1, to));
    setFocusIdx(i);
    buttonsRef.current[i]?.focus();
    jump(shown[i]!);
  };

  return (
    <div
      ref={railRef}
      role="toolbar"
      aria-orientation="vertical"
      aria-label="Jump to letter"
      // The strip takes the drag, rather than the page scrolling under the finger.
      className="relative flex w-5 shrink-0 select-none touch-none flex-col justify-around py-1"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        lastRef.current = null;
        jumpAt(e.clientY);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) jumpAt(e.clientY);
      }}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        setScrub(null);
      }}
      onPointerCancel={() => setScrub(null)}
    >
      {shown.map((entry, i) => (
        <button
          key={entry.letter}
          ref={(el) => {
            buttonsRef.current[i] = el;
          }}
          type="button"
          tabIndex={i === focus ? 0 : -1}
          aria-label={`Jump to ${entry.letter}`}
          onClick={() => {
            // Keyboard activation; a pointer already jumped on press.
            lastRef.current = null;
            jump(entry);
          }}
          onFocus={() => setFocusIdx(i)}
          onKeyDown={(e) => {
            const to =
              e.key === 'ArrowDown'
                ? i + 1
                : e.key === 'ArrowUp'
                  ? i - 1
                  : e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? shown.length - 1
                      : null;
            if (to === null) return;
            e.preventDefault();
            lastRef.current = null;
            moveFocus(to);
          }}
          className={cn(
            'min-h-0 rounded text-center text-[10px] font-semibold leading-none outline-none focus-visible:ring-2 focus-visible:ring-ring',
            entry.present ? 'text-foreground/70 hover:text-primary' : 'text-muted-foreground/35',
          )}
        >
          {entry.letter}
        </button>
      ))}
      {/* Above the list's sticky letter headers (z-20), and clear of its scrollbar,
          which a phone draws over the list's right edge. */}
      {scrub && (
        <div
          aria-hidden
          className="pointer-events-none absolute right-9 z-30 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-primary text-lg font-semibold text-primary-foreground shadow-lg"
          style={{ top: scrub.y }}
        >
          {scrub.letter}
        </div>
      )}
    </div>
  );
}
