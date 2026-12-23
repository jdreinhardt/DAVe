import { useEffect, useEffectEvent, useLayoutEffect } from 'react';
import type { RefObject } from 'react';

// Shared by the popovers that float over forms and modals: the date picker,
// its time list, and the time zone picker.

// Above every modal (the highest in use is z-[70]).
export const FLOATING_Z = 'z-[100]';

/**
 * Places `popRef` under `anchorRef` (above it when there's no room below),
 * kept on screen. Writes the position straight to the element before paint
 * rather than through state, so the popover never renders at a wrong spot.
 * Fixed and portalled, so a modal's `overflow: auto` can't clip it.
 */
export function useAnchoredPosition(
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
export function useOutsidePress(refs: RefObject<HTMLElement | null>[], onOutside: () => void) {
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
export function stopBubbling(e: React.SyntheticEvent) {
  e.stopPropagation();
}
