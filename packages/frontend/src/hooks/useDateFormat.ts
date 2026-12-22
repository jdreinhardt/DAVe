import { useMemo } from 'react';
import { useSettings } from '../contexts/Settings';
import { resolveDateFormat } from '../lib/dateFormat';
import type { DateFormat } from '../lib/dateFormat';

/** The week-start, clock and time zone settings, resolved against the browser. */
export function useDateFormat(): DateFormat {
  const { weekStart, timeFormat, timeZone } = useSettings();
  return useMemo(
    () => resolveDateFormat(weekStart, timeFormat, navigator.language, timeZone),
    [weekStart, timeFormat, timeZone],
  );
}
