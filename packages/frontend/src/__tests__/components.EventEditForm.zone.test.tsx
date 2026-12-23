import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { EventJson } from '@dave/shared';
import EventEditForm from '../components/EventEditForm';

// The form shows a zoneless (UTC or floating) event in the view's zone. Saving it
// must not ask the server to rewrite it into that zone unless the user chose one.

vi.mock('../contexts/Settings.js', () => ({
  useSettings: () => ({ weekStart: 'auto', timeFormat: '24h', timeZone: 'America/Chicago' }),
}));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

const base: EventJson = {
  uid: 'e1',
  summary: 'Standup',
  description: '',
  location: '',
  start: '2026-07-15T14:00:00.000Z',
  end: '2026-07-15T15:00:00.000Z',
  allDay: false,
  tzid: null,
  recurrenceRule: null,
  recurrenceId: null,
  alarms: [],
  attendees: [],
  calendarId: 'cal',
  color: null,
};

function save(initial: EventJson, isNew: boolean): EventJson {
  const onSave = vi.fn();
  render(
    <EventEditForm
      initial={initial}
      calendars={[]}
      selectedCalendarId="cal"
      isNew={isNew}
      saving={false}
      onSave={onSave}
      onCancel={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: isNew ? /create/i : /^save/i }));
  return onSave.mock.calls[0]![0] as EventJson;
}

describe('EventEditForm time zone on save', () => {
  it('an existing zoneless event is saved without a zone, at the same instant', () => {
    const saved = save(base, false);
    expect(saved.tzid).toBeNull();
    expect(saved.start).toBe(base.start);
  });

  it('an existing zoned event keeps its zone', () => {
    expect(save({ ...base, tzid: 'Europe/Berlin' }, false).tzid).toBe('Europe/Berlin');
  });

  it('a new event gets the view zone', () => {
    expect(save({ ...base, tzid: 'America/Chicago' }, true).tzid).toBe('America/Chicago');
  });
});
