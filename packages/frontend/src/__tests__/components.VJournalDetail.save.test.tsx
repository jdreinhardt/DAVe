// A note or journal edit stays open until the server accepts it, so a save it
// refuses leaves what the user typed in place for another try (#73).
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, screen, waitFor } from '@testing-library/react';
import type { Note } from '@dave/shared';
import VJournalDetail from '../components/VJournalDetail';

vi.mock('../contexts/Settings.js', () => ({
  useSettings: () => ({ weekStart: 'auto', timeFormat: '24h', timeZone: 'UTC' }),
}));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

const note: Note = {
  uid: 'n1',
  etag: '"e1"',
  collectionUrl: '/c/',
  collectionId: 'c',
  data: {
    uid: 'n1',
    summary: 'Shopping',
    description: 'eggs',
    dtstart: null,
    lastModified: null,
    categories: [],
    relations: [],
    collectionUrl: '/c/',
  },
} as Note;

function editAndSave(onSave: () => void | Promise<unknown>) {
  render(
    <VJournalDetail
      note={note}
      mode="note"
      calendars={[]}
      saving={false}
      onSave={onSave}
      onDelete={() => {}}
    />,
  );
  fireEvent.click(screen.getByTitle('Edit'));
  fireEvent.change(screen.getByDisplayValue('Shopping'), { target: { value: 'Groceries' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
}

describe('saving a note edit', () => {
  it('keeps the form and the edit when the save is refused', async () => {
    const onSave = vi.fn(() => Promise.reject(new Error('refused')));
    editAndSave(onSave);
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByDisplayValue('Groceries')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  });

  it('closes the form once the save goes through', async () => {
    editAndSave(() => Promise.resolve());
    await waitFor(() => expect(screen.getByTitle('Edit')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('closes it straight away for a caller that returns nothing', () => {
    editAndSave(() => undefined);
    return waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
  });
});
