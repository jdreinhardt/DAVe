// #43: RFC 5545 §3.8.2.3 has DUE take DTSTART's value type. The task form edits
// both dates under one "All day" setting, so it never saves a DATE with a
// DATE-TIME, and it fixes a mixed pair another client wrote on the next save.
//
// The process runs in Chicago (CST, UTC−6, in December), the display zone.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
import type { TaskJson } from '@dave/shared';
import TaskEditForm from '../components/TaskEditForm';

vi.hoisted(() => {
  process.env.TZ = 'America/Chicago';
});
vi.mock('../contexts/Settings.js', () => ({
  useSettings: () => ({ weekStart: 'auto', timeFormat: '24h', timeZone: 'auto' }),
}));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-22T18:00:00.000Z')); // noon CST
});
afterEach(() => {
  vi.useRealTimers();
});

const task = (over: Partial<TaskJson>): TaskJson => ({
  uid: 't1',
  summary: 'task',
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

function renderForm(initial: TaskJson) {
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
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const saved = (): TaskJson => {
    save();
    return onSave.mock.calls.at(-1)![0] as TaskJson;
  };
  return { onSave, save, saved };
}

const allDay = () => screen.getByRole('checkbox', { name: 'All day' }) as HTMLInputElement;
const specifyStart = () =>
  screen.getByRole('checkbox', { name: 'Specify start' }) as HTMLInputElement;

describe('task start and due share a value type', () => {
  it('turning off all-day makes both dates timed, start before due', () => {
    const { saved } = renderForm(task({ dtstart: '2026-12-20', due: '2026-12-22' }));
    expect(allDay().checked).toBe(true);
    fireEvent.click(allDay());
    const data = saved();
    expect(data.dtstart).toBe('2026-12-20T15:00:00.000Z'); // 09:00 CST
    expect(data.due).toBe('2026-12-22T18:00:00.000Z'); // 12:00 CST
  });

  it('turning on all-day makes both dates days, in the display zone', () => {
    const { saved } = renderForm(
      // 09:00 CST on the 22nd, and 20:00 CST on the 22nd (already the 23rd in UTC).
      task({ dtstart: '2026-12-22T15:00:00.000Z', due: '2026-12-23T02:00:00.000Z' }),
    );
    expect(allDay().checked).toBe(false);
    fireEvent.click(allDay());
    const data = saved();
    expect(data.dtstart).toBe('2026-12-22');
    expect(data.due).toBe('2026-12-22');
  });

  it('a date start with a timed due opens timed and saves both timed', () => {
    const { saved } = renderForm(task({ dtstart: '2026-12-20', due: '2026-12-23T02:00:00.000Z' }));
    expect(allDay().checked).toBe(false);
    const data = saved();
    expect(data.dtstart).toBe('2026-12-20T15:00:00.000Z');
    expect(data.due).toBe('2026-12-23T02:00:00.000Z');
  });

  it('a timed start with a date due opens timed and saves both timed', () => {
    const { saved } = renderForm(task({ dtstart: '2026-12-22T15:00:00.000Z', due: '2026-12-24' }));
    expect(allDay().checked).toBe(false);
    const data = saved();
    expect(data.dtstart).toBe('2026-12-22T15:00:00.000Z');
    expect(data.due).toBe('2026-12-24T18:00:00.000Z');
  });

  it('switching to all-day and back restores the stored times exactly', () => {
    // Seconds the time field can't show must survive an unchanged save.
    const initial = { dtstart: '2026-12-22T15:00:30.000Z', due: '2026-12-23T02:00:00.000Z' };
    const { saved } = renderForm(task(initial));
    fireEvent.click(allDay());
    fireEvent.click(allDay());
    const data = saved();
    expect(data.dtstart).toBe(initial.dtstart);
    expect(data.due).toBe(initial.due);
  });

  it('a timed start alone stays timed', () => {
    const { saved } = renderForm(task({ dtstart: '2026-12-22T15:00:00.000Z' }));
    const data = saved();
    expect(data.dtstart).toBe('2026-12-22T15:00:00.000Z');
    expect(data.due).toBeNull();
  });

  // A due equal to the start would break RFC 5545 §3.8.2.3, which has DUE later
  // than DTSTART (#65); the start alone gives the repeat its date.
  it('turning on repeat adds no due to a task with a timed start', () => {
    const { saved } = renderForm(task({ dtstart: '2026-12-22T15:00:00.000Z' }));
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.change(screen.getByDisplayValue('Does not repeat'), {
      target: { value: 'DAILY' },
    });
    const data = saved();
    expect(data.rrule).toMatch(/^FREQ=DAILY/);
    expect(data.dtstart).toBe('2026-12-22T15:00:00.000Z');
    expect(data.due).toBeNull();
  });

  it('turning on repeat adds no due to a task with a date start', () => {
    const { saved } = renderForm(task({ dtstart: '2026-12-20' }));
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.change(screen.getByDisplayValue('Does not repeat'), {
      target: { value: 'DAILY' },
    });
    const data = saved();
    expect(data.dtstart).toBe('2026-12-20');
    expect(data.due).toBeNull();
  });
});

describe('due before start', () => {
  it("won't save until the due date is moved to or after the start", () => {
    const { onSave, save, saved } = renderForm(task({ dtstart: '2026-12-22', due: '2026-12-20' }));
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe("The due date can't be before the start.");

    const due = screen.getByRole('textbox', { name: 'Due' });
    fireEvent.change(due, { target: { value: '12/22/2026' } });
    fireEvent.blur(due);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(saved().due).toBe('2026-12-22');
  });

  it('compares timed dates by time, not only by day', () => {
    const { onSave, save } = renderForm(
      // Due 08:00 CST, start 09:00 CST, the same day.
      task({ dtstart: '2026-12-22T15:00:00.000Z', due: '2026-12-22T14:00:00.000Z' }),
    );
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});

describe('specify start', () => {
  it('is off for a task without a start, which saves none', () => {
    const { saved } = renderForm(task({ due: '2026-12-22' }));
    expect(specifyStart().checked).toBe(false);
    expect(screen.queryByLabelText('Start date')).toBeNull();
    expect(saved().dtstart).toBeNull();
  });

  it('is on for a task with a start', () => {
    renderForm(task({ dtstart: '2026-12-20', due: '2026-12-22' }));
    expect(specifyStart().checked).toBe(true);
    expect(screen.getByLabelText('Start date')).toBeTruthy();
  });

  it('turning it on starts at the due date', () => {
    const { saved } = renderForm(task({ due: '2026-12-22' }));
    fireEvent.click(specifyStart());
    expect(saved().dtstart).toBe('2026-12-22');
  });

  it('turning it on starts at a timed due, timed', () => {
    const { saved } = renderForm(task({ due: '2026-12-23T02:00:00.000Z' }));
    fireEvent.click(specifyStart());
    const data = saved();
    expect(data.dtstart).toBe('2026-12-23T02:00:00.000Z');
    expect(data.due).toBe('2026-12-23T02:00:00.000Z');
  });

  it('turning it off removes the start, and back on restores it', () => {
    const { saved } = renderForm(task({ dtstart: '2026-12-20', due: '2026-12-22' }));
    fireEvent.click(specifyStart());
    expect(screen.queryByLabelText('Start date')).toBeNull();
    expect(saved().dtstart).toBeNull();
    fireEvent.click(specifyStart());
    expect(saved().dtstart).toBe('2026-12-20');
  });

  it('a removed start no longer blocks an earlier due', () => {
    const { saved } = renderForm(task({ dtstart: '2026-12-22', due: '2026-12-20' }));
    fireEvent.click(specifyStart());
    const data = saved();
    expect(data.dtstart).toBeNull();
    expect(data.due).toBe('2026-12-20');
  });
});

// #62: a repeat with neither date has nothing to recur from.
describe('a repeating task keeps a date', () => {
  it('turning on repeat for an undated task fills in today as its due', () => {
    const { saved } = renderForm(task({}));
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.change(screen.getByDisplayValue('Does not repeat'), {
      target: { value: 'DAILY' },
    });
    const data = saved();
    expect(data.rrule).toMatch(/^FREQ=DAILY/);
    expect(data.due).toBe('2026-12-22');
  });

  it("won't save a repeating task once its due is cleared", () => {
    const { onSave, save } = renderForm(task({ rrule: 'FREQ=DAILY', due: '2026-12-22' }));
    const due = screen.getByRole('textbox', { name: 'Due' });
    fireEvent.change(due, { target: { value: '' } });
    fireEvent.blur(due);
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('A repeating task needs a due date.');
  });

  it('saves a repeating task another client stored without dates as it is', () => {
    const { saved } = renderForm(task({ rrule: 'FREQ=DAILY' }));
    const data = saved();
    expect(data.dtstart).toBeNull();
    expect(data.due).toBeNull();
  });
});
