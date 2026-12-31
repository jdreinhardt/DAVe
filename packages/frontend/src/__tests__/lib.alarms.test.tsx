import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { AlarmJson, EventJson, TaskJson } from '@dave/shared';
import EventEditForm from '../components/EventEditForm';
import TaskEditForm from '../components/TaskEditForm';
import {
  alarmToDraft,
  dayTimeToTiming,
  defaultTaskAnchor,
  draftDayTime,
  draftToAlarm,
  followAllDay,
  formatAlarmTrigger,
  newAlarmDraft,
  showsAsDayTime,
  visibleAlarms,
} from '../lib/alarms';
import { resolveDateFormat } from '../lib/dateFormat';

vi.mock('../contexts/Settings.js', () => ({
  useSettings: () => ({ weekStart: 'auto', timeFormat: '24h', timeZone: 'UTC' }),
}));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

const fmt = resolveDateFormat('auto', '24h', 'en-US', 'UTC');

describe('alarm drafts', () => {
  it('pass an absolute alarm through unchanged', () => {
    const alarm: AlarmJson = {
      action: 'DISPLAY',
      trigger: '2026-12-22T14:00:00.000Z',
      description: 'Ping',
    };
    expect(draftToAlarm(alarmToDraft(alarm), 'Meeting')).toEqual(alarm);
  });

  it('pass a compound duration through unchanged', () => {
    const alarm: AlarmJson = {
      action: 'EMAIL',
      trigger: '-PT1H30M',
      description: '',
      related: 'END',
    };
    const draft = alarmToDraft(alarm);
    expect(draft.triggerType).toBe('fixed');
    expect(draftToAlarm(draft, 'Meeting')).toEqual(alarm);
  });

  it('keep RELATED and the description of an editable relative alarm', () => {
    const alarm: AlarmJson = {
      action: 'DISPLAY',
      trigger: '-PT5M',
      description: 'Wrap up',
      related: 'END',
    };
    const draft = alarmToDraft(alarm);
    expect(draft.triggerType).toBe('relative');
    expect(draftToAlarm({ ...draft, n: 10 }, 'Meeting')).toEqual({ ...alarm, trigger: '-PT10M' });
  });

  // The key is how the server finds the VALARM to edit in place; without it an
  // edited alarm is rebuilt and loses its sound, UID and X- properties.
  it('send the key back for an edited alarm, and none for a new one', () => {
    const relative: AlarmJson = { action: 'AUDIO', trigger: '-PT5M', description: '', key: 'u:A1' };
    const absolute: AlarmJson = {
      action: 'DISPLAY',
      trigger: '2026-12-22T14:00:00.000Z',
      description: 'Ping',
      key: 'h:abc',
    };
    expect(draftToAlarm({ ...alarmToDraft(relative), n: 20 }, 'Meeting').key).toBe('u:A1');
    expect(draftToAlarm(alarmToDraft(absolute), 'Meeting').key).toBe('h:abc');
    expect(draftToAlarm(newAlarmDraft(), 'Meeting')).not.toHaveProperty('key');
  });
});

describe('alarm actions', () => {
  it('keep a NONE placeholder and an AUDIO alarm as read', () => {
    const none: AlarmJson = {
      action: 'NONE',
      trigger: '1976-04-01T00:55:45.000Z',
      description: '',
    };
    const audio: AlarmJson = {
      action: 'AUDIO',
      trigger: '-PT10M',
      description: '',
      related: 'START',
    };
    expect(alarmToDraft(none).triggerType).toBe('fixed');
    expect(draftToAlarm(alarmToDraft(none), 'Meeting')).toEqual(none);
    expect(draftToAlarm(alarmToDraft(audio), 'Meeting')).toEqual(audio);
  });

  it('leave NONE placeholders out of the visible list', () => {
    expect(
      visibleAlarms<AlarmJson>([
        { action: 'NONE', trigger: '1976-04-01T00:55:45.000Z', description: '' },
        { action: 'AUDIO', trigger: '-PT10M', description: '' },
      ]).map((a) => a.action),
    ).toEqual(['AUDIO']);
  });
});

describe('alarm descriptions', () => {
  const alarm = (description: string, trigger = '-PT15M'): AlarmJson => ({
    action: 'DISPLAY',
    trigger,
    description,
    related: 'START',
  });

  it('follow a rename when they were the old title', () => {
    expect(draftToAlarm(alarmToDraft(alarm('Meeting')), 'Meeting').description).toBe('');
    expect(
      draftToAlarm(alarmToDraft(alarm('Meeting', '2026-07-15T13:00:00.000Z')), 'Meeting')
        .description,
    ).toBe('');
  });

  it("follow the title when they were the serializer's untitled default", () => {
    expect(draftToAlarm(alarmToDraft(alarm('Reminder')), '').description).toBe('');
  });

  it('keep text another client wrote', () => {
    expect(draftToAlarm(alarmToDraft(alarm('Bring slides')), 'Meeting').description).toBe(
      'Bring slides',
    );
    expect(draftToAlarm(alarmToDraft(alarm('Reminder')), 'Meeting').description).toBe('Reminder');
  });
});

describe('formatAlarmTrigger', () => {
  it('labels relative triggers, naming the end when RELATED=END', () => {
    expect(formatAlarmTrigger('-PT15M', fmt)).toBe('15 minutes before');
    expect(formatAlarmTrigger('-PT1H', fmt, 'END')).toBe('1 hour before end');
  });

  it('names the date a task alarm counts from', () => {
    expect(formatAlarmTrigger('-PT1H30M', fmt, 'END', 'task')).toBe('90 minutes before due');
    expect(formatAlarmTrigger('-P1D', fmt, 'START', 'task')).toBe('1 day before start');
    expect(formatAlarmTrigger('PT0S', fmt, 'END', 'task')).toBe('At due time');
  });

  it('returns unreadable text as-is instead of throwing', () => {
    expect(formatAlarmTrigger('garbage', fmt)).toBe('garbage');
  });
});

describe('TaskEditForm with an absolute alarm', () => {
  const initial: TaskJson = {
    uid: 't1',
    summary: 'with alarm',
    description: '',
    status: 'NEEDS-ACTION',
    priority: null,
    dtstart: null,
    due: '2026-12-22',
    completed: null,
    percentComplete: null,
    lastModified: null,
    categories: [],
    relations: [],
    collectionUrl: '/c/',
    alarms: [
      // Older servers' clients and our own pre-fix parser sent the basic form.
      { action: 'DISPLAY', trigger: '20261222T140000Z', description: 'x' },
      { action: 'DISPLAY', trigger: '2026-12-22T15:00:00.000Z', description: 'y' },
    ],
    rrule: null,
  };

  it('renders, shows the time, and saves both alarms back unchanged', () => {
    const onSave = vi.fn();
    render(
      <TaskEditForm
        initial={initial}
        calendars={[]}
        isNew={false}
        saving={false}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByText(/15:00/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^save/i }));
    expect(onSave.mock.calls[0]![0].alarms).toEqual(initial.alarms);
  });
});

describe('TaskEditForm with a renamed title and a placeholder alarm', () => {
  const initial: TaskJson = {
    uid: 't2',
    summary: 'Meeting',
    description: '',
    status: 'NEEDS-ACTION',
    priority: null,
    dtstart: null,
    due: '2026-12-22',
    completed: null,
    percentComplete: null,
    lastModified: null,
    categories: [],
    relations: [],
    collectionUrl: '/c/',
    alarms: [
      { action: 'NONE', trigger: '1976-04-01T00:55:45.000Z', description: '' },
      { action: 'DISPLAY', trigger: '-PT15M', description: 'Meeting', related: 'START' },
    ],
    rrule: null,
  };

  it('hides the placeholder, saves it back, and lets the alarm text follow the title', () => {
    const onSave = vi.fn();
    render(
      <TaskEditForm
        initial={initial}
        calendars={[]}
        isNew={false}
        saving={false}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    expect(screen.queryByText(/1976/)).toBeNull();
    fireEvent.change(screen.getByDisplayValue('Meeting'), { target: { value: 'Standup' } });
    fireEvent.click(screen.getByRole('button', { name: /^save/i }));
    const saved = onSave.mock.calls[0]![0];
    expect(saved.summary).toBe('Standup');
    expect(saved.alarms).toEqual([
      initial.alarms[0],
      { action: 'DISPLAY', trigger: '-PT15M', description: '', related: 'START' },
    ]);
  });
});

// #42: a task alarm counts from a date the task has. RELATED=START needs a
// DTSTART and RELATED=END a DUE (RFC 5545 §3.8.6.3), and most tasks only have a
// due date. Timed dates here; all-day ones get their own editor (#54, below).
describe('task alarm anchors', () => {
  const task = (over: Partial<TaskJson>): TaskJson => ({
    uid: 't3',
    summary: 'Anchored',
    description: '',
    status: 'NEEDS-ACTION',
    priority: null,
    dtstart: null,
    due: null,
    completed: null,
    percentComplete: null,
    lastModified: null,
    categories: [],
    relations: [],
    collectionUrl: '/c/',
    alarms: [],
    rrule: null,
    ...over,
  });

  const renderForm = (initial: TaskJson) => {
    const onSave = vi.fn();
    render(
      <TaskEditForm
        initial={initial}
        calendars={[]}
        isNew={false}
        saving={false}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    const more = screen.queryByRole('button', { name: 'More options' });
    if (more) fireEvent.click(more);
    return onSave;
  };

  const save = () => fireEvent.click(screen.getByRole('button', { name: /^save/i }));
  const addReminder = () => fireEvent.click(screen.getByRole('button', { name: 'Add reminder' }));
  const clearDate = (label: string) => {
    const field = screen.getByLabelText(label);
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.blur(field);
  };
  const anchorOptions = () =>
    Array.from(
      (screen.getByLabelText('Counts from') as HTMLSelectElement).options,
      (o) => o.textContent,
    );

  it('picks the due date, else the start, else nothing', () => {
    expect(defaultTaskAnchor({ start: true, due: true })).toBe('END');
    expect(defaultTaskAnchor({ start: true, due: false })).toBe('START');
    expect(defaultTaskAnchor({ start: false, due: false })).toBeNull();
    expect(newAlarmDraft().related).toBe('START'); // events
  });

  it('counts a new reminder from the due date', () => {
    const onSave = renderForm(
      task({ due: '2026-12-22T17:00:00.000Z', dtstart: '2026-12-20T09:00:00.000Z' }),
    );
    addReminder();
    expect(anchorOptions()).toEqual(['before due', 'before start']);
    save();
    expect(onSave.mock.calls[0]![0].alarms).toEqual([
      { action: 'DISPLAY', trigger: '-PT15M', description: '', related: 'END' },
    ]);
  });

  it('counts a new reminder from the start when there is no due date', () => {
    const onSave = renderForm(task({ dtstart: '2026-12-20T09:00:00.000Z' }));
    addReminder();
    expect(anchorOptions()).toEqual(['before start']);
    save();
    expect(onSave.mock.calls[0]![0].alarms[0].related).toBe('START');
  });

  it('offers no reminder on a task with neither date', () => {
    renderForm(task({}));
    expect(
      (screen.getByRole('button', { name: 'Add reminder' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText('Set a due or start date to add a reminder.')).toBeTruthy();
  });

  it("won't save a new reminder whose date was cleared, until it counts from another", () => {
    const onSave = renderForm(
      task({ due: '2026-12-22T17:00:00.000Z', dtstart: '2026-12-20T09:00:00.000Z' }),
    );
    addReminder();
    clearDate('Due');
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(
      'Counts from the due date, which is empty. Set a due date, count from the start date, or remove the reminder.',
    );

    fireEvent.change(screen.getByLabelText('Counts from'), { target: { value: 'START' } });
    expect(screen.queryByRole('alert')).toBeNull();
    save();
    expect(onSave.mock.calls[0]![0].alarms[0].related).toBe('START');
  });

  it("won't save a stored reminder once the date it counts from is cleared", () => {
    const alarm: AlarmJson = {
      action: 'DISPLAY',
      trigger: '-PT1H30M', // read-only in the form, still relative
      description: 'x',
      related: 'START',
    };
    const onSave = renderForm(task({ dtstart: '2026-12-20T09:00:00.000Z', alarms: [alarm] }));
    expect(screen.getByText('90 minutes before start')).toBeTruthy();
    clearDate('Start date');
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(
      'Counts from the start date, which is empty. Set a start date, or remove the reminder.',
    );
  });

  it("only warns about another client's reminder with no date, until it's edited", () => {
    const alarm: AlarmJson = {
      action: 'DISPLAY',
      trigger: '-PT15M',
      description: 'x',
      related: 'START',
    };
    const onSave = renderForm(task({ due: '2026-12-22T17:00:00.000Z', alarms: [alarm] }));
    expect(
      screen.getByText(
        "Counts from the start date, which this task doesn't have, so other apps may ignore it.",
      ),
    ).toBeTruthy();
    // The current anchor stays selectable next to the dates the task has.
    expect(anchorOptions()).toEqual(['before due', 'before start']);
    save();
    expect(onSave.mock.calls[0]![0].alarms).toEqual([alarm]);

    fireEvent.change(screen.getByDisplayValue('15'), { target: { value: '30' } });
    save();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});

// #54: an all-day date counts from midnight at the start of its day, so the old
// default ("15 minutes before due") fired at 23:45 the night before.
describe('reminders on an all-day date', () => {
  const trigger = (day: number, time: string) =>
    draftToAlarm({ ...newAlarmDraft('END'), ...dayTimeToTiming(day, time) }, '').trigger;

  it('default to 09:00 on the day, stored relative to the date', () => {
    expect(draftToAlarm(newAlarmDraft('END', true), '')).toEqual({
      action: 'DISPLAY',
      trigger: 'PT9H',
      description: '',
      related: 'END',
    });
    // Timed dates keep 15 minutes before.
    expect(draftToAlarm(newAlarmDraft('END'), '').trigger).toBe('-PT15M');
  });

  it('write a time on a day as a duration from that midnight', () => {
    expect(trigger(0, '09:00')).toBe('PT9H');
    expect(trigger(-1, '21:00')).toBe('-PT3H');
    expect(trigger(-1, '21:30')).toBe('-PT150M');
    expect(trigger(-1, '00:00')).toBe('-P1D');
    expect(trigger(-7, '00:00')).toBe('-P1W');
    expect(trigger(-2, '09:00')).toBe('-PT39H');
    // Zero is a real trigger, not "at least 1 minute".
    expect(trigger(0, '00:00')).toBe('PT0M');
  });

  it('read any editable trigger back as a day and time', () => {
    const at = (t: string) =>
      draftDayTime(alarmToDraft({ action: 'DISPLAY', trigger: t, description: '' }));
    expect(at('PT9H')).toEqual({ day: 0, time: '09:00' });
    expect(at('-PT3H')).toEqual({ day: -1, time: '21:00' });
    expect(at('-PT15M')).toEqual({ day: -1, time: '23:45' });
    expect(at('-P2D')).toEqual({ day: -2, time: '00:00' });
    expect(at('PT0M')).toEqual({ day: 0, time: '00:00' });
  });

  it('label a trigger with the time it fires', () => {
    expect(formatAlarmTrigger('PT9H', fmt, 'END', 'task', true)).toBe('09:00 day of due');
    expect(formatAlarmTrigger('-PT3H', fmt, 'END', 'task', true)).toBe('21:00 day before due');
    expect(formatAlarmTrigger('-PT15M', fmt, 'END', 'task', true)).toBe('23:45 day before due');
    expect(formatAlarmTrigger('-PT1H30M', fmt, 'START', 'task', true)).toBe(
      '22:30 day before start',
    );
    expect(formatAlarmTrigger('-P2D', fmt, 'START', 'task', true)).toBe(
      '00:00 2 days before start',
    );
    expect(formatAlarmTrigger('P1DT9H', fmt, 'END', 'task', true)).toBe('09:00 day after due');
    const fmt12 = resolveDateFormat('auto', '12h', 'en-US', 'UTC');
    expect(formatAlarmTrigger('PT9H', fmt12, 'END', 'task', true)).toBe('9:00 AM day of due');
  });

  it('move a new, untouched reminder to the other default when all-day is switched', () => {
    const fresh = newAlarmDraft('END', true);
    expect(draftToAlarm(followAllDay(fresh, false), '').trigger).toBe('-PT15M');
    expect(draftToAlarm(followAllDay(newAlarmDraft('END'), true), '').trigger).toBe('PT9H');
    const edited = { ...fresh, ...dayTimeToTiming(-1, '21:00') };
    expect(followAllDay(edited, false)).toBe(edited);
    const stored = alarmToDraft({
      action: 'DISPLAY',
      trigger: 'PT9H',
      description: '',
      related: 'END',
    });
    expect(followAllDay(stored, false)).toBe(stored);
  });

  describe('in the task form', () => {
    const task = (over: Partial<TaskJson>): TaskJson => ({
      uid: 't4',
      summary: 'All day',
      description: '',
      status: 'NEEDS-ACTION',
      priority: null,
      dtstart: null,
      due: '2027-01-15',
      completed: null,
      percentComplete: null,
      lastModified: null,
      categories: [],
      relations: [],
      collectionUrl: '/c/',
      alarms: [],
      rrule: null,
      ...over,
    });
    const renderForm = (initial: TaskJson) => {
      const onSave = vi.fn();
      render(
        <TaskEditForm
          initial={initial}
          calendars={[]}
          isNew={false}
          saving={false}
          onSave={onSave}
          onCancel={() => {}}
        />,
      );
      const more = screen.queryByRole('button', { name: 'More options' });
      if (more) fireEvent.click(more);
      return onSave;
    };
    const save = () => fireEvent.click(screen.getByRole('button', { name: /^save/i }));
    const time = () => screen.getByRole('combobox', { name: 'Reminder time' });
    const day = () => screen.getByLabelText('Reminder day') as HTMLSelectElement;
    const savedAlarms = (onSave: ReturnType<typeof vi.fn>) =>
      (onSave.mock.calls.at(-1)![0] as TaskJson).alarms;

    it('adds a reminder at 09:00 on the due date', () => {
      const onSave = renderForm(task({ dtstart: '2027-01-10' }));
      fireEvent.click(screen.getByRole('button', { name: 'Add reminder' }));
      expect(time()).toHaveProperty('value', '09:00');
      expect(day().selectedOptions[0]!.textContent).toBe('day of');
      expect(
        Array.from(
          (screen.getByLabelText('Counts from') as HTMLSelectElement).options,
          (o) => o.textContent,
        ),
      ).toEqual(['due', 'start']);
      save();
      expect(savedAlarms(onSave)).toEqual([
        { action: 'DISPLAY', trigger: 'PT9H', description: '', related: 'END' },
      ]);
    });

    it('edits the reminder as a time on a day', () => {
      const onSave = renderForm(task({}));
      fireEvent.click(screen.getByRole('button', { name: 'Add reminder' }));
      fireEvent.change(day(), { target: { value: '-1' } });
      fireEvent.change(time(), { target: { value: '21:00' } });
      fireEvent.keyDown(time(), { key: 'Enter' });
      save();
      expect(savedAlarms(onSave)[0]!.trigger).toBe('-PT3H');
    });

    it("shows another client's minutes-before reminder as the time it fires, and keeps it", () => {
      const alarm: AlarmJson = {
        action: 'DISPLAY',
        trigger: '-PT15M',
        description: 'x',
        related: 'END',
      };
      const onSave = renderForm(task({ alarms: [alarm] }));
      expect(time()).toHaveProperty('value', '23:45');
      expect(day().selectedOptions[0]!.textContent).toBe('day before');
      save();
      expect(savedAlarms(onSave)).toEqual([alarm]);
    });

    it('moves a new reminder to the timed default when all-day is turned off', () => {
      const onSave = renderForm(task({}));
      fireEvent.click(screen.getByRole('button', { name: 'Add reminder' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'All day' }));
      expect(screen.getByDisplayValue('15')).toBeTruthy();
      save();
      expect(savedAlarms(onSave)[0]!.trigger).toBe('-PT15M');
    });
  });
});

// #70: #54's bug in the event form. An all-day event's start is a date too.
describe('reminders on an all-day event', () => {
  it('label a start-relative trigger with the time it fires', () => {
    expect(formatAlarmTrigger('PT9H', fmt, 'START', 'event', true)).toBe('09:00 on the day');
    expect(formatAlarmTrigger('-PT3H', fmt, undefined, 'event', true)).toBe('21:00 day before');
    expect(formatAlarmTrigger('-PT15M', fmt, 'START', 'event', true)).toBe('23:45 day before');
  });

  // DTEND is the midnight after the last day; naming a day from it would mislead.
  it('keep the duration label for an end-relative trigger', () => {
    expect(showsAsDayTime(true, 'END', 'event')).toBe(false);
    expect(showsAsDayTime(true, 'END', 'task')).toBe(true);
    expect(formatAlarmTrigger('-PT3H', fmt, 'END', 'event', true)).toBe('3 hours before end');
  });

  describe('in the event form', () => {
    const event = (over: Partial<EventJson>): EventJson => ({
      uid: 'e2',
      summary: 'Holiday',
      description: '',
      location: '',
      start: '2027-01-15',
      end: '2027-01-16',
      allDay: true,
      tzid: null,
      recurrenceRule: null,
      recurrenceId: null,
      alarms: [],
      attendees: [],
      calendarId: 'cal',
      color: null,
      ...over,
    });
    const renderForm = (initial: EventJson) => {
      const onSave = vi.fn();
      render(
        <EventEditForm
          initial={initial}
          calendars={[]}
          selectedCalendarId="cal"
          isNew={false}
          saving={false}
          onSave={onSave}
          onCancel={() => {}}
        />,
      );
      const more = screen.queryByRole('button', { name: 'More options' });
      if (more) fireEvent.click(more);
      return onSave;
    };
    const save = () => fireEvent.click(screen.getByRole('button', { name: /^save/i }));
    const add = () => fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const time = () => screen.getByRole('combobox', { name: 'Reminder time' });
    const day = () => screen.getByLabelText('Reminder day') as HTMLSelectElement;
    const savedAlarms = (onSave: ReturnType<typeof vi.fn>) =>
      (onSave.mock.calls.at(-1)![0] as EventJson).alarms;

    it('adds a reminder at 09:00 on the day', () => {
      const onSave = renderForm(event({}));
      add();
      expect(time()).toHaveProperty('value', '09:00');
      expect(day().selectedOptions[0]!.textContent).toBe('on the day');
      save();
      expect(savedAlarms(onSave)).toEqual([
        { action: 'DISPLAY', trigger: 'PT9H', description: '', related: 'START' },
      ]);
    });

    it('edits the reminder as a time on a day', () => {
      const onSave = renderForm(event({}));
      add();
      fireEvent.change(day(), { target: { value: '-1' } });
      fireEvent.change(time(), { target: { value: '21:00' } });
      fireEvent.keyDown(time(), { key: 'Enter' });
      save();
      expect(savedAlarms(onSave)[0]!.trigger).toBe('-PT3H');
    });

    it("shows another client's minutes-before reminder as the time it fires, and keeps it", () => {
      const alarm: AlarmJson = {
        action: 'DISPLAY',
        trigger: '-PT15M',
        description: 'x',
        related: 'START',
      };
      const onSave = renderForm(event({ alarms: [alarm] }));
      expect(time()).toHaveProperty('value', '23:45');
      expect(day().selectedOptions[0]!.textContent).toBe('day before');
      save();
      expect(savedAlarms(onSave)).toEqual([alarm]);
    });

    it('moves a new reminder to the timed default when all-day is turned off', () => {
      const onSave = renderForm(event({}));
      add();
      fireEvent.click(screen.getByRole('checkbox', { name: 'All day' }));
      expect(screen.getByDisplayValue('15')).toBeTruthy();
      save();
      expect(savedAlarms(onSave)[0]!.trigger).toBe('-PT15M');
    });

    it('keeps 15 minutes before on a timed event', () => {
      const onSave = renderForm(
        event({
          start: '2027-01-15T14:00:00.000Z',
          end: '2027-01-15T15:00:00.000Z',
          allDay: false,
        }),
      );
      add();
      save();
      expect(savedAlarms(onSave)[0]!.trigger).toBe('-PT15M');
    });
  });
});
