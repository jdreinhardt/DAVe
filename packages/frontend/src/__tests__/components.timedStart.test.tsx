// Dates in the task and journal forms, and how a journal's date is shown.
//
// The process runs in Chicago and the clock is pinned to 2026-12-22 21:30 CST,
// already 2026-12-23 in UTC, so a UTC "today" or a browser-zone format shows up as
// the wrong day.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
import type { Note, NoteJson, TaskJson } from '@dave/shared';
import VJournalEditForm, { emptyJournalJson } from '../components/VJournalEditForm';
import VJournalDetail from '../components/VJournalDetail';
import TaskEditForm from '../components/TaskEditForm';
import { formatDateMaybeTime, resolveDateFormat } from '../lib/dateFormat';

vi.hoisted(() => {
  process.env.TZ = 'America/Chicago';
});
const settings = vi.hoisted(() => ({ timeZone: 'auto' }));
vi.mock('../contexts/Settings.js', () => ({
  useSettings: () => ({ weekStart: 'auto', timeFormat: '24h', timeZone: settings.timeZone }),
}));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

const NOW = new Date('2026-12-23T03:30:00.000Z'); // 21:30 CST on 2026-12-22
const LOCAL_DAY = '2026-12-22';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  settings.timeZone = 'auto';
});
afterEach(() => {
  vi.useRealTimers();
});

function submitJournal(initial: NoteJson, isNew: boolean): NoteJson {
  const onSave = vi.fn();
  render(
    <VJournalEditForm
      initial={initial}
      calendars={[]}
      mode="journal"
      isNew={isNew}
      saving={false}
      onSave={onSave}
      onCancel={() => {}}
    />,
  );
  fireEvent.submit(screen.getByRole('button', { name: /create|save/i }).closest('form')!);
  return onSave.mock.calls[0]![0] as NoteJson;
}

describe('new journal default date', () => {
  it('is the local day, not the UTC one', () => {
    expect(emptyJournalJson('/c/', 'u1').dtstart).toBe(LOCAL_DAY);
    const saved = submitJournal({ ...emptyJournalJson('/c/', 'u1'), summary: 'x' }, true);
    expect(saved.dtstart).toBe(LOCAL_DAY);
  });
});

describe('a timed start survives an edit and save', () => {
  it('journal: a DATE-TIME DTSTART keeps its time', () => {
    // 20:00 CST on 2026-12-22, as the API returns it.
    const initial = { ...emptyJournalJson('/c/', 'j1', '2026-12-23T02:00:00.000Z'), summary: 'j' };
    expect(submitJournal(initial, false).dtstart).toBe('2026-12-23T02:00:00.000Z');
  });

  it('journal: a DATE DTSTART stays a date', () => {
    const initial = { ...emptyJournalJson('/c/', 'j1', '2026-12-20'), summary: 'j' };
    expect(submitJournal(initial, false).dtstart).toBe('2026-12-20');
  });

  it('task: a timed DTSTART keeps its time, and DUE is unchanged', () => {
    const onSave = vi.fn();
    const initial: TaskJson = {
      uid: 't1',
      summary: 'timed task',
      description: '',
      status: 'NEEDS-ACTION',
      priority: null,
      dtstart: '2026-12-22T15:00:00.000Z', // 09:00 CST
      due: '2026-12-23T02:00:00.000Z', // 20:00 CST
      completed: null,
      percentComplete: null,
      lastModified: null,
      categories: [],
      relations: [],
      collectionUrl: '/c/',
      alarms: [],
      rrule: null,
    };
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
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const saved = onSave.mock.calls[0]![0] as TaskJson;
    expect(saved.dtstart).toBe('2026-12-22T15:00:00.000Z');
    expect(saved.due).toBe('2026-12-23T02:00:00.000Z');
  });
});

describe('journal date display', () => {
  const journal = (dtstart: string): Note =>
    ({
      uid: 'j1',
      url: '/c/j1.ics',
      etag: '"e"',
      collectionId: 'c',
      collectionUrl: '/c/',
      data: {
        uid: 'j1',
        summary: 'evening journal',
        description: 'body',
        dtstart,
        lastModified: null,
        categories: [],
        relations: [],
        collectionUrl: '/c/',
      },
    }) as Note;

  const renderDetail = (note: Note) =>
    render(
      <VJournalDetail
        note={note}
        mode="journal"
        calendars={[]}
        saving={false}
        onSave={() => {}}
        onDelete={() => {}}
        onClose={() => {}}
      />,
    );

  it('the detail view shows a timed journal with its time, in the display zone', () => {
    renderDetail(journal('2026-12-23T02:00:00.000Z'));
    expect(screen.getByText('Dec 22, 2026, 20:00')).toBeTruthy();
  });

  it('the detail view follows the time zone setting, not the browser', () => {
    settings.timeZone = 'Asia/Tokyo';
    renderDetail(journal('2026-12-23T02:00:00.000Z'));
    expect(screen.getByText('Dec 23, 2026, 11:00')).toBeTruthy();
  });

  it('a date-only journal shows just its own day', () => {
    renderDetail(journal('2026-12-22'));
    expect(screen.getByText('Dec 22, 2026')).toBeTruthy();
  });

  it('formatDateMaybeTime adds the time only to a timed value', () => {
    const fmt = resolveDateFormat('auto', '24h', 'en-US', 'America/Chicago');
    expect(formatDateMaybeTime('2026-12-22', fmt)).toBe('Dec 22, 2026');
    expect(formatDateMaybeTime('2026-12-23T02:00:00.000Z', fmt)).toBe('Dec 22, 2026, 20:00');
  });
});
