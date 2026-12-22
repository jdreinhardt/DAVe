import { useMemo } from 'react';
import { useSettings } from '../contexts/Settings';
import { resolveDateFormat } from '../lib/dateFormat';
import type { DateFormat } from '../lib/dateFormat';

/** The week-start and clock settings, resolved against the browser's locale. */
export function useDateFormat(): DateFormat {
  const { weekStart, timeFormat } = useSettings();
  return useMemo(() => resolveDateFormat(weekStart, timeFormat), [weekStart, timeFormat]);
}
