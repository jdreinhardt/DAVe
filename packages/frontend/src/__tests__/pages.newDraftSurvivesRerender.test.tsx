import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { Calendar } from '@dave/shared';
import NotesPage from '../pages/NotesPage.js';
import JournalsPage from '../pages/JournalsPage.js';

// A new note/journal is an unsaved draft held only in the edit form's state. The
// form resets itself whenever its `initial.uid` changes, so the page must hand it
// the same uid for the life of one draft. It used to mint a fresh uid on every
// render, and any page re-render (search typing, a background refetch landing)
// silently wiped what the user had typed.

vi.mock('../api/notes.js', () => ({
  fetchNotes: vi.fn(async () => ({ notes: [], total: 0 })),
  createNote: vi.fn(),
  updateNote: vi.fn(),
  deleteNote: vi.fn(),
  triggerNotesSync: vi.fn(async () => {}),
}));
vi.mock('../api/journals.js', () => ({
  fetchJournals: vi.fn(async () => ({ journals: [], total: 0 })),
  createJournal: vi.fn(),
  updateJournal: vi.fn(),
  deleteJournal: vi.fn(),
  triggerJournalsSync: vi.fn(async () => {}),
}));

const notesCollection: Calendar = {
  id: 'notes',
  url: '/dav/calendars/testuser/notes/',
  displayName: 'Notes',
  description: '',
  color: '#0082C9',
  ctag: '',
  syncToken: '',
  components: ['VJOURNAL'],
  timezone: '',
};

vi.mock('../api/collections.js', () => ({ getCalendars: vi.fn(async () => [notesCollection]) }));

const hidden = new Set<string>();
vi.mock('../contexts/CollectionVisibility.js', () => ({
  useCollectionVisibility: () => ({ hiddenVJournalCollections: hidden }),
}));
vi.mock('../contexts/NoteDrag.js', () => ({
  useNoteDrag: () => ({ startDrag: vi.fn(), endDrag: vi.fn() }),
}));
vi.mock('../contexts/Settings.js', () => ({
  useSettings: () => ({ notesDefaultView: 'list', journalsDefaultView: 'list' }),
}));
vi.mock('../hooks/useIsMobile.js', () => ({ useIsMobile: () => false }));

const pages = [
  {
    kind: 'note',
    Page: NotesPage,
    path: '/notes',
    newButton: /new note/i,
    search: 'Search notes…',
  },
  {
    kind: 'journal',
    Page: JournalsPage,
    path: '/journals',
    newButton: /new journal/i,
    search: 'Search journals…',
  },
] as const;

describe.each(pages)('new $kind draft', ({ Page, path, newButton, search }) => {
  function renderPage() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>
          <Page />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  async function openNewDraft() {
    fireEvent.click(await screen.findByRole('button', { name: newButton }));
    return {
      title: (await screen.findByPlaceholderText('Title')) as HTMLInputElement,
      body: screen.getByPlaceholderText(/write your note/i) as HTMLTextAreaElement,
    };
  }

  beforeEach(() => {
    localStorage.clear();
  });

  it('keeps typed title and body when the page re-renders', async () => {
    renderPage();
    const { title, body } = await openNewDraft();

    fireEvent.change(title, { target: { value: 'Typed title' } });
    fireEvent.change(body, { target: { value: 'Typed body' } });

    // Any page-level state change re-renders the page; the search box is the
    // simplest one to drive.
    fireEvent.change(screen.getByPlaceholderText(search), { target: { value: 'x' } });

    await waitFor(() => expect(screen.getByPlaceholderText(search)).toHaveValue('x'));
    expect(screen.getByPlaceholderText('Title')).toHaveValue('Typed title');
    expect(screen.getByPlaceholderText(/write your note/i)).toHaveValue('Typed body');
  });

  it('starts blank again after the draft is cancelled and reopened', async () => {
    renderPage();
    const { title } = await openNewDraft();
    fireEvent.change(title, { target: { value: 'Abandoned' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByPlaceholderText('Title')).not.toBeInTheDocument());

    const reopened = await openNewDraft();
    expect(reopened.title).toHaveValue('');
  });
});
