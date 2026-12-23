import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { AlarmJson, TaskJson } from '@dave/shared';
import TaskEditForm from '../components/TaskEditForm';
import { alarmToDraft, draftToAlarm, formatAlarmTrigger } from '../lib/alarms';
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
    expect(draftToAlarm(alarmToDraft(alarm))).toEqual(alarm);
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
    expect(draftToAlarm(draft)).toEqual(alarm);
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
    expect(draftToAlarm({ ...draft, n: 10 })).toEqual({ ...alarm, trigger: '-PT10M' });
  });
});

describe('formatAlarmTrigger', () => {
  it('labels relative triggers, naming the end when RELATED=END', () => {
    expect(formatAlarmTrigger('-PT15M', fmt)).toBe('15 minutes before');
    expect(formatAlarmTrigger('-PT1H', fmt, 'END')).toBe('1 hour before end');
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
