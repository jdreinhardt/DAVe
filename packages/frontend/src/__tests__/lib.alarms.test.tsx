import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { AlarmJson, TaskJson } from '@dave/shared';
import TaskEditForm from '../components/TaskEditForm';
import {
  alarmToDraft,
  draftToAlarm,
  formatAlarmTrigger,
  newAlarmDraft,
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
