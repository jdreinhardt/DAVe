import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueries, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Search,
  UserRound,
  Plus,
  Download,
  Upload,
  Trash2,
  ChevronDown,
  X,
  PencilLine,
  GitMerge,
  MoreHorizontal,
  MoreVertical,
  ArrowLeft,
  ArrowDown,
  ArrowDown01,
  ArrowDownAZ,
  ArrowUp,
  ArrowUp10,
  ArrowUpAZ,
  Check,
  ChevronUp,
  Mail,
  MessageSquare,
  Phone,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { ToolbarPrimaryEnd } from '../components/ToolbarFilters';
import { CONTACT_COLUMNS, SORT_BY } from '@dave/shared';
import type { AddressBook, Contact, ContactColumn, ContactJson } from '@dave/shared';
import { getAddressBooks, getContacts } from '../api/collections';
import {
  createContact,
  updateContact,
  deleteContact,
  importContacts,
  exportContactsUrl,
  writeResponseToContact,
} from '../api/contacts';
import { bulkFailureNote, writeErrorMessage } from '../api/client';
import { useCollectionVisibility } from '../contexts/CollectionVisibility';
import { useContactDrag } from '../contexts/ContactDrag';
import { useSettings } from '../contexts/Settings';
import type { ContactSubtitleField, ContactSortSettings, SortBy } from '../contexts/Settings';
import { cn, phoneHref } from '../lib/utils';
import ContactDetail, { AccentBar, Avatar } from '../components/ContactDetail';
import ContactEditForm, { emptyContactJson } from '../components/ContactEditForm';
import DeleteContactDialog from '../components/DeleteContactDialog';
import BulkDeleteDialog from '../components/BulkDeleteDialog';
import BulkEditModal, { applyBulkEdit } from '../components/BulkEditModal';
import type {
  BulkEditConfig,
  FieldId as BulkEditFieldId,
  Op as BulkEditOp,
} from '../components/BulkEditModal';
import MergeContactsModal, { mergeContactData } from '../components/MergeContactsModal';
import AlphabetRail from '../components/AlphabetRail';
import TagFilterButton, { NONE_TAG } from '../components/TagFilterButton';
import { Toast, useToast } from '../components/Toast';
import {
  FLOATING_Z,
  stopBubbling,
  useAnchoredPosition,
  useOutsidePress,
} from '../components/floating';
import { useHotkey } from '../hooks/useHotkey';
import { useIsMobile } from '../hooks/useIsMobile';
import { todayInZone } from '../lib/timeZone';
import { useDateFormat } from '../hooks/useDateFormat';
import {
  COLUMN_BREAKPOINTS,
  COLUMN_LABELS,
  COLUMN_WIDTHS,
  callablePhone,
  clampWidth,
  columnValue,
  contactField,
  displayName,
  groupContacts,
  highlightParts,
  moveColumn,
  parseColumnWidths,
  preferredValue,
  railEntries,
  sortHasRail,
  sortIsNumeric,
  searchContact,
  searchTerms,
  sortContacts,
} from '../lib/contactList';
import { WIDTH_LIMITS } from '../lib/contactList';
import type { ColumnContext, ColumnWidths, SearchField, SearchHit } from '../lib/contactList';

// ── localStorage helpers ──────────────────────────────────────────────────────

function loadPref<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw !== null ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function savePref(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

// ── Search ────────────────────────────────────────────────────────────────────

/** Whether a contact passes the tag filter: any chosen tag, or none for NONE_TAG. */
function matchesTags(c: Contact, tags: string[]): boolean {
  const { categories } = c.data;
  return tags.some((t) => (t === NONE_TAG ? categories.length === 0 : categories.includes(t)));
}

/** The tags every contact has, in the first one's order. */
function sharedTags(contacts: Contact[]): string[] {
  const [first, ...rest] = contacts;
  return (first?.data.categories ?? []).filter((t) =>
    rest.every((c) => c.data.categories.includes(t)),
  );
}

/** The value every contact shares for `field` ('' if none has one), or null when they differ. */
function sharedValue(contacts: Contact[], field: 'organization' | 'title'): string | null {
  const values = new Set(contacts.map((c) => c.data[field]));
  return values.size === 1 ? [...values][0]! : null;
}

// ── Panel modes ───────────────────────────────────────────────────────────────

type Panel =
  | { mode: 'detail'; contact: Contact }
  | { mode: 'create' }
  | { mode: 'edit'; contact: Contact }
  | { mode: 'empty' };

// ── Page ──────────────────────────────────────────────────────────────────────

export default function ContactsPage() {
  const queryClient = useQueryClient();
  const { startDrag, endDrag } = useContactDrag();
  const {
    contactSort,
    updateContactSort,
    contactSubtitleField,
    contactColumns,
    updateContactColumns,
    contactQuickActions,
  } = useSettings();
  const { locale } = useDateFormat();

  const location = useLocation();
  const navigate = useNavigate();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingSelectId, setPendingSelectId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  // Where a shift-click range starts: the contact last checked or opened.
  const selectionAnchorRef = useRef<string | null>(null);
  const [search, setSearch] = useState('');
  // Tags to show (any of them); empty shows everything. Kept per device, as in Notes.
  const [tagFilter, setTagFilter] = useState<string[]>(() => {
    const v = loadPref<unknown>('contacts.tags', []);
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
  });
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const viewMenuButtonRef = useRef<HTMLButtonElement>(null);
  // The address book picked in the menu, read when the file picker returns.
  const importTargetRef = useRef<string | null>(null);
  const [panel, setPanel] = useState<Panel>({ mode: 'empty' });
  // Bumped each time "New contact" is pressed, so it always opens a fresh form
  // rather than the one already open.
  const [draftKey, setDraftKey] = useState(0);

  useEffect(() => {
    const id = (location.state as { selectId?: string } | null)?.selectId;
    if (!id) return;
    setPendingSelectId(id);
    navigate(location.pathname + location.search, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location]);
  const [deleteTarget, setDeleteTarget] = useState<Contact | null>(null);
  const { toast, showToast, dismiss: dismissToast } = useToast();
  const [createAbId, setCreateAbId] = useState<string>('');
  const [editAbId, setEditAbId] = useState<string>('');
  const [showBulkDelete, setShowBulkDelete] = useState(false);
  const [bulkEdit, setBulkEdit] = useState<{ field: BulkEditFieldId; op?: BulkEditOp } | null>(
    null,
  );
  const [showMerge, setShowMerge] = useState(false);
  const importFileRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { hiddenAddressBooks } = useCollectionVisibility();

  const isMobile = useIsMobile();

  // ── Panel resize ──────────────────────────────────────────────────────────
  // Same model as Notes and Journals: the list takes the room left over, and the
  // detail and multi-select panels on its right keep the width they were dragged to.
  const PANEL_MIN = 280;
  const PANEL_MAX = 1200;
  const [detailWidth, setDetailWidth] = useState<number>(() =>
    loadPref('contacts.detailWidth', 560),
  );
  const [multiWidth, setMultiWidth] = useState<number>(() => loadPref('contacts.panelWidth', 440));
  useEffect(() => savePref('contacts.detailWidth', detailWidth), [detailWidth]);
  useEffect(() => savePref('contacts.panelWidth', multiWidth), [multiWidth]);
  useEffect(() => savePref('contacts.tags', tagFilter), [tagFilter]);
  // Column widths set by dragging a header's edge; per device, like the panel widths,
  // since the right width depends on the screen.
  const [columnWidths, setColumnWidths] = useState<ColumnWidths>(() => {
    try {
      return parseColumnWidths(localStorage.getItem('contacts.columnWidths'));
    } catch {
      return {};
    }
  });
  useEffect(() => savePref('contacts.columnWidths', columnWidths), [columnWidths]);
  const setColumnWidth = useCallback((key: ContactColumn | 'name', px: number | null) => {
    setColumnWidths((w) => {
      const next = { ...w };
      if (px === null) delete next[key];
      else next[key] = clampWidth(key, px);
      return next;
    });
  }, []);

  const startResize = useCallback(
    (e: React.MouseEvent, width: number, setWidth: (w: number) => void) => {
      e.preventDefault();
      const paneEl = (e.currentTarget as HTMLElement).parentElement;
      const rowEl = paneEl?.parentElement;
      const startX = e.clientX;
      // Start from the rendered width (it may be capped below the stored value), so
      // there's no dead zone at the start of the drag.
      const startWidth = paneEl?.getBoundingClientRect().width ?? width;
      const onMove = (ev: MouseEvent) => {
        // Leave the list its minimum, so the panel can't push it off the row.
        const rowW = rowEl?.getBoundingClientRect().width ?? PANEL_MAX;
        const cap = Math.min(PANEL_MAX, rowW - 320);
        setWidth(Math.max(PANEL_MIN, Math.min(cap, startWidth + startX - ev.clientX)));
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [],
  );

  const isMultiSelect = selectedIds.size > 0;

  // ── Data fetching ────────────────────────────────────────────────────────

  const abQuery = useQuery({
    queryKey: ['addressbooks'],
    queryFn: getAddressBooks,
    staleTime: 5 * 60_000,
  });

  const contactQueries = useQueries({
    queries: (abQuery.data ?? []).map((ab) => ({
      queryKey: ['contacts', ab.id],
      queryFn: () => getContacts(ab.id),
      staleTime: 2 * 60_000,
      enabled: !!abQuery.data,
    })),
  });

  const isLoadingContacts = abQuery.isLoading || contactQueries.some((q) => q.isLoading);

  const addressBooks = useMemo(() => abQuery.data ?? [], [abQuery.data]);
  const addressBookById = useMemo(
    () => new Map(addressBooks.map((ab) => [ab.id, ab])),
    [addressBooks],
  );
  // Column values, and sorting by them (an address book's name, a birthday's month).
  const columnCtx: ColumnContext = useMemo(
    () => ({ locale, addressBookName: (id) => addressBookById.get(id)?.displayName ?? '' }),
    [locale, addressBookById],
  );

  const allContacts: Contact[] = useMemo(
    () =>
      sortContacts(
        contactQueries.flatMap((q) => q.data ?? []),
        contactSort.sortBy,
        contactSort.sortDir,
        columnCtx,
      ),
    [contactQueries, contactSort, columnCtx],
  );

  // Every tag in use, for the filter and as suggestions while typing one.
  const allTags = useMemo(
    () =>
      [...new Set(allContacts.flatMap((c) => c.data.categories))].sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: 'base' }),
      ),
    [allContacts],
  );

  const terms = useMemo(() => searchTerms(search), [search]);
  // Search hits by contact: which field matched, for rows where it isn't on show.
  const { filtered, hits } = useMemo(() => {
    let result = allContacts.filter((c) => !hiddenAddressBooks.has(c.addressBookId));
    if (tagFilter.length) result = result.filter((c) => matchesTags(c, tagFilter));
    const hits = new Map<string, SearchHit>();
    if (terms.length) {
      // The name, and the subtitle under it, already show their match.
      const shown = new Set<SearchField>(['name']);
      if (contactSubtitleField) shown.add(contactSubtitleField);
      result = result.filter((c) => {
        const hit = searchContact(c, terms, shown);
        if (hit) hits.set(c.id, hit);
        return !!hit;
      });
    }
    return { filtered: result, hits };
  }, [allContacts, terms, tagFilter, hiddenAddressBooks, contactSubtitleField]);

  const groups = useMemo(
    () => groupContacts(filtered, contactSort.sortBy, columnCtx),
    [filtered, contactSort.sortBy, columnCtx],
  );

  const rail = useMemo(
    () => railEntries(groups, contactSort.sortDir),
    [groups, contactSort.sortDir],
  );
  const listScrollRef = useRef<HTMLDivElement>(null);
  // The rail only helps when the list scrolls; a short one shows everything already.
  const [listOverflows, setListOverflows] = useState(false);
  useEffect(() => {
    const el = listScrollRef.current;
    if (!el) return;
    const check = () => setListOverflows(el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [groups, isLoadingContacts]);
  // Scrolls a group's heading to the top of the list, under the column headers.
  const jumpToGroup = useCallback((label: string) => {
    const scroller = listScrollRef.current;
    if (!scroller) return;
    const group = [...scroller.querySelectorAll<HTMLElement>('[data-group]')].find(
      (el) => el.dataset.group === label,
    );
    if (!group) return;
    const headers = scroller.querySelector<HTMLElement>('[data-column-headers]');
    scroller.scrollTop = group.offsetTop - (headers?.offsetHeight ?? 0);
  }, []);

  // The list in the order it's shown (catch-all groups last), for shift-click ranges.
  const shownOrder = useMemo(() => groups.flatMap(([, cs]) => cs.map((c) => c.id)), [groups]);

  useEffect(() => {
    if (!pendingSelectId || allContacts.length === 0) return;
    const contact = allContacts.find((c) => c.id === pendingSelectId);
    const id = pendingSelectId;
    setPendingSelectId(null);
    if (contact) {
      setSelectedId(id);
      setPanel({ mode: 'detail', contact });
      requestAnimationFrame(() => {
        document
          .querySelector<HTMLElement>(`[data-uid="${id}"]`)
          ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    }
  }, [pendingSelectId, allContacts]);

  const selectedContact = allContacts.find((c) => c.id === selectedId) ?? null;
  const selectedContacts = useMemo(
    () => allContacts.filter((c) => selectedIds.has(c.id)),
    [allContacts, selectedIds],
  );

  const visibleAddressBooks = addressBooks.filter((ab) => !hiddenAddressBooks.has(ab.id));

  // The chosen columns, less the one the subtitle already shows under the name.
  const listColumns = useMemo(
    () => contactColumns.filter((col) => col !== contactSubtitleField),
    [contactColumns, contactSubtitleField],
  );

  // ── Selection helpers ────────────────────────────────────────────────────

  const toggleSelect = useCallback(
    (id: string, shift = false) => {
      const anchor = selectionAnchorRef.current;
      setSelectedIds((prev) => {
        const next = new Set(prev);
        const from = anchor ? shownOrder.indexOf(anchor) : -1;
        const to = shownOrder.indexOf(id);
        if (shift && from >= 0 && to >= 0) {
          // A range is added to the selection, as a file manager's shift-click does.
          for (let i = Math.min(from, to); i <= Math.max(from, to); i++) next.add(shownOrder[i]!);
        } else if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
      selectionAnchorRef.current = id;
    },
    [shownOrder],
  );

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  // ── Mutations ────────────────────────────────────────────────────────────

  // A failed two-write operation (move, merge) may have changed the server before
  // it failed: reload the address books it touched rather than trust the list.
  const refetchBooks = (...abIds: string[]) => {
    for (const id of new Set(abIds)) {
      void queryClient.invalidateQueries({ queryKey: ['contacts', id] });
    }
  };

  const createMutation = useMutation({
    mutationFn: ({ abId, data }: { abId: string; data: ContactJson }) => createContact(abId, data),
    onMutate: async ({ abId, data }) => {
      await queryClient.cancelQueries({ queryKey: ['contacts', abId] });
      const prev = queryClient.getQueryData<Contact[]>(['contacts', abId]);
      const tempId = `__optimistic_${Date.now()}`;
      const tempContact: Contact = { id: tempId, url: '', etag: '', addressBookId: abId, data };
      queryClient.setQueryData<Contact[]>(['contacts', abId], (old) => [
        ...(old ?? []),
        tempContact,
      ]);
      return { prev, abId, tempId };
    },
    onSuccess: (result, _, ctx) => {
      const created = writeResponseToContact(result);
      queryClient.setQueryData<Contact[]>(['contacts', created.addressBookId], (old) =>
        (old ?? []).map((c) => (c.id === ctx?.tempId ? created : c)),
      );
      setSelectedId(created.id);
      setPanel({ mode: 'detail', contact: created });
      showToast('Contact created');
    },
    onError: (e, _, ctx) => {
      if (ctx) queryClient.setQueryData(['contacts', ctx.abId], ctx.prev);
      showToast(writeErrorMessage(e, 'Failed to create contact. Please try again.'));
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ contact, data }: { contact: Contact; data: ContactJson }) =>
      updateContact(contact.addressBookId, contact.id, data, contact.etag),
    onMutate: async ({ contact, data }) => {
      await queryClient.cancelQueries({ queryKey: ['contacts', contact.addressBookId] });
      const prev = queryClient.getQueryData<Contact[]>(['contacts', contact.addressBookId]);
      queryClient.setQueryData<Contact[]>(['contacts', contact.addressBookId], (old) =>
        (old ?? []).map((c) => (c.id === contact.id ? { ...c, data } : c)),
      );
      return { prev, addressBookId: contact.addressBookId };
    },
    onSuccess: (result, { contact }) => {
      const updated = writeResponseToContact(result);
      // Reconcile with server response (gets the authoritative etag)
      queryClient.setQueryData<Contact[]>(['contacts', contact.addressBookId], (old) =>
        (old ?? []).map((c) => (c.id === updated.id ? updated : c)),
      );
      setPanel({ mode: 'detail', contact: updated });
      showToast('Contact saved');
    },
    onError: (e, _, ctx) => {
      if (ctx) queryClient.setQueryData(['contacts', ctx.addressBookId], ctx.prev);
      showToast(writeErrorMessage(e, 'Failed to save contact. Please try again.'));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (c: Contact) => deleteContact(c.addressBookId, c.id, c.etag),
    onMutate: async (contact) => {
      await queryClient.cancelQueries({ queryKey: ['contacts', contact.addressBookId] });
      const prev = queryClient.getQueryData<Contact[]>(['contacts', contact.addressBookId]);
      queryClient.setQueryData<Contact[]>(['contacts', contact.addressBookId], (old) =>
        (old ?? []).filter((c) => c.id !== contact.id),
      );
      setDeleteTarget(null);
      if (selectedId === contact.id) {
        setSelectedId(null);
        setPanel({ mode: 'empty' });
      }
      return { prev, addressBookId: contact.addressBookId };
    },
    onSuccess: () => {
      showToast('Contact deleted');
    },
    onError: (e, _, ctx) => {
      if (ctx) queryClient.setQueryData(['contacts', ctx.addressBookId], ctx.prev);
      setDeleteTarget(null);
      showToast(writeErrorMessage(e, 'Failed to delete contact. Please try again.'));
    },
  });

  // Single-contact move, with any edits: the server copies it over, then deletes
  // the original, and undoes the copy if the original can't be deleted.
  const moveMutation = useMutation({
    mutationFn: async ({
      contact,
      data,
      newAbId,
    }: {
      contact: Contact;
      data: ContactJson;
      newAbId: string;
    }) => {
      const created = await updateContact(
        contact.addressBookId,
        contact.id,
        data,
        contact.etag,
        newAbId,
      );
      return { created, oldAbId: contact.addressBookId, oldId: contact.id };
    },
    onSuccess: ({ created, oldAbId, oldId }) => {
      queryClient.setQueryData<Contact[]>(['contacts', oldAbId], (old) =>
        (old ?? []).filter((c) => c.id !== oldId),
      );
      const newContact = writeResponseToContact(created);
      queryClient.setQueryData<Contact[]>(['contacts', created.addressBookId], (old) => [
        ...(old ?? []),
        newContact,
      ]);
      if (selectedId === oldId) {
        setSelectedId(newContact.id);
        setPanel({ mode: 'detail', contact: newContact });
      }
      showToast('Contact moved');
    },
    onError: (e, { contact, newAbId }) => {
      refetchBooks(contact.addressBookId, newAbId);
      showToast(writeErrorMessage(e, 'Failed to move contact. Please try again.'));
    },
  });

  // Bulk move: fires all moves in parallel, updates each cache entry
  const bulkMoveMutation = useMutation({
    mutationFn: ({ contacts, newAbId }: { contacts: Contact[]; newAbId: string }) =>
      Promise.allSettled(
        contacts.map(async (contact) => {
          const created = await updateContact(
            contact.addressBookId,
            contact.id,
            contact.data,
            contact.etag,
            newAbId,
          );
          return { created, oldAbId: contact.addressBookId, oldId: contact.id };
        }),
      ),
    onSuccess: (results, { contacts, newAbId }) => {
      for (const r of results) {
        if (r.status === 'fulfilled') {
          const { created, oldAbId, oldId } = r.value;
          queryClient.setQueryData<Contact[]>(['contacts', oldAbId], (old) =>
            (old ?? []).filter((c) => c.id !== oldId),
          );
          queryClient.setQueryData<Contact[]>(['contacts', created.addressBookId], (old) => [
            ...(old ?? []),
            writeResponseToContact(created),
          ]);
        }
      }
      if (results.some((r) => r.status === 'rejected')) {
        refetchBooks(newAbId, ...contacts.map((c) => c.addressBookId));
      }
      const ok = results.filter((r) => r.status === 'fulfilled').length;
      clearSelection();
      showToast(`Moved ${ok} contact${ok !== 1 ? 's' : ''}${bulkFailureNote(results)}`);
    },
    onError: () => showToast('Bulk move failed.'),
  });

  const mergeMutation = useMutation({
    mutationFn: async ({
      primary,
      secondary,
      mergedData,
    }: {
      primary: Contact;
      secondary: Contact;
      mergedData: ReturnType<typeof mergeContactData>;
    }) => {
      // The merged contact is saved before the other one is deleted, so a failure
      // in between leaves a duplicate, never a loss.
      const updated = await updateContact(
        primary.addressBookId,
        primary.id,
        mergedData,
        primary.etag,
      );
      await deleteContact(secondary.addressBookId, secondary.id, secondary.etag);
      return { updated, secondary };
    },
    onSuccess: ({ updated, secondary }) => {
      const updatedContact = writeResponseToContact(updated);
      queryClient.setQueryData<Contact[]>(['contacts', updatedContact.addressBookId], (old) =>
        (old ?? []).map((c) => (c.id === updatedContact.id ? updatedContact : c)),
      );
      queryClient.setQueryData<Contact[]>(['contacts', secondary.addressBookId], (old) =>
        (old ?? []).filter((c) => c.id !== secondary.id),
      );
      setShowMerge(false);
      clearSelection();
      setSelectedId(updatedContact.id);
      setPanel({ mode: 'detail', contact: updatedContact });
      showToast('Contacts merged');
    },
    onError: (e, { primary, secondary }) => {
      setShowMerge(false);
      // The merged contact may already be saved: reload, or the list keeps its old
      // ETag and the next edit of it is refused as a conflict.
      refetchBooks(primary.addressBookId, secondary.addressBookId);
      showToast(writeErrorMessage(e, 'Failed to merge contacts. Please try again.'));
    },
  });

  const importMutation = useMutation({
    mutationFn: ({ abId, vcf }: { abId: string; vcf: string }) => importContacts(abId, vcf),
    onSuccess: (result, { abId }) => {
      void queryClient.invalidateQueries({ queryKey: ['contacts', abId] });
      const failed = result.failed ? ` (${result.failed} failed)` : '';
      showToast(`Imported ${result.imported} contact${result.imported !== 1 ? 's' : ''}${failed}`);
    },
    onError: (e) => showToast(writeErrorMessage(e, 'Import failed. Please try again.')),
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: (contacts: Contact[]) =>
      Promise.allSettled(contacts.map((c) => deleteContact(c.addressBookId, c.id, c.etag))),
    onSuccess: (results, contacts) => {
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') {
          const c = contacts[i]!;
          queryClient.setQueryData<Contact[]>(['contacts', c.addressBookId], (old) =>
            (old ?? []).filter((x) => x.id !== c.id),
          );
        }
      });
      const ok = results.filter((r) => r.status === 'fulfilled').length;
      setShowBulkDelete(false);
      clearSelection();
      setSelectedId(null);
      setPanel({ mode: 'empty' });
      showToast(`Deleted ${ok} contact${ok !== 1 ? 's' : ''}${bulkFailureNote(results)}`);
    },
    onError: () => {
      setShowBulkDelete(false);
      showToast('Bulk delete failed.');
    },
  });

  const bulkEditMutation = useMutation({
    mutationFn: ({ contacts, config }: { contacts: Contact[]; config: BulkEditConfig }) =>
      Promise.allSettled(
        contacts.flatMap((contact) => {
          const newData = applyBulkEdit(contact.data, config);
          // Removing a tag a contact doesn't have, say: nothing to write.
          if (JSON.stringify(newData) === JSON.stringify(contact.data)) return [];
          return [
            updateContact(contact.addressBookId, contact.id, newData, contact.etag).then(
              (result) => ({ result, contact }),
            ),
          ];
        }),
      ),
    onSuccess: (results) => {
      for (const r of results) {
        if (r.status === 'fulfilled') {
          const updated = writeResponseToContact(r.value.result);
          queryClient.setQueryData<Contact[]>(['contacts', updated.addressBookId], (old) =>
            (old ?? []).map((c) => (c.id === updated.id ? updated : c)),
          );
        }
      }
      const ok = results.filter((r) => r.status === 'fulfilled').length;
      setBulkEdit(null);
      if (results.length === 0) showToast('Nothing to change');
      else showToast(`Updated ${ok} contact${ok !== 1 ? 's' : ''}${bulkFailureNote(results)}`);
    },
    onError: () => {
      setBulkEdit(null);
      showToast('Bulk edit failed.');
    },
  });

  // ── UI handlers ──────────────────────────────────────────────────────────

  const defaultAbId = (): string => visibleAddressBooks[0]?.id ?? addressBooks[0]?.id ?? '';

  const closePanel = () => {
    setPanel({ mode: 'empty' });
    setSelectedId(null);
  };

  const handleNewContact = () => {
    const abId = createAbId || defaultAbId();
    setCreateAbId(abId);
    setDraftKey((k) => k + 1);
    clearSelection();
    setPanel({ mode: 'create' });
    setSelectedId(null);
  };

  const handleSelectContact = (c: Contact) => {
    selectionAnchorRef.current = c.id;
    setSelectedId(c.id);
    setPanel({ mode: 'detail', contact: c });
  };

  const handleEdit = (c: Contact) => {
    setEditAbId(c.addressBookId);
    setPanel({ mode: 'edit', contact: c });
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    const abId = importTargetRef.current ?? defaultAbId();
    importTargetRef.current = null;
    if (!abId) {
      showToast('No address book available');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => importMutation.mutate({ abId, vcf: reader.result as string });
    reader.readAsText(file);
  };

  const handleExport = (ab: AddressBook, ids?: string[], filename?: string) => {
    const a = document.createElement('a');
    a.href = exportContactsUrl(ab.id, ids);
    a.download = filename ?? `${ab.displayName || ab.id}.vcf`;
    a.click();
  };

  const exportContact = (c: Contact) => {
    const ab = addressBookById.get(c.addressBookId);
    if (ab) handleExport(ab, [c.id], `${displayName(c)}.vcf`);
  };

  const exportSelection = () => {
    const byAb = new Map<string, string[]>();
    for (const c of selectedContacts) {
      if (!byAb.has(c.addressBookId)) byAb.set(c.addressBookId, []);
      byAb.get(c.addressBookId)!.push(c.id);
    }
    const date = todayInZone();
    for (const [abId, ids] of byAb) {
      const ab = addressBookById.get(abId);
      // One file per address book, each named after it, so the downloads don't all
      // share one name.
      const suffix = byAb.size > 1 ? `-${ab?.displayName || abId}` : '';
      if (ab) handleExport(ab, ids, `dave-export-${date}${suffix}.vcf`);
    }
  };

  const startContactDrag = (c: Contact) => {
    // Dragging a checked contact moves the whole selection; otherwise just this one.
    if (selectedIds.has(c.id) && selectedIds.size > 1) {
      startDrag(c, (targetAbId) =>
        bulkMoveMutation.mutate({ contacts: selectedContacts, newAbId: targetAbId }),
      );
    } else {
      startDrag(c, (targetAbId) =>
        moveMutation.mutate({ contact: c, data: c.data, newAbId: targetAbId }),
      );
    }
  };

  // ── Keyboard shortcuts ────────────────────────────────────────────────────

  const dialogOpen = !!deleteTarget || showBulkDelete || bulkEdit !== null || showMerge;

  useHotkey('/', (e) => {
    e.preventDefault();
    searchRef.current?.focus();
    searchRef.current?.select();
  });

  useHotkey('n', () => {
    if (!dialogOpen) handleNewContact();
  });

  // Esc steps back one level: a search being typed → cleared, selection → cleared,
  // edit → detail, detail → closed. An open dialog handles its own Esc.
  useHotkey(
    'Escape',
    () => {
      if (dialogOpen) return;
      if (search && document.activeElement === searchRef.current) setSearch('');
      else if (isMultiSelect) clearSelection();
      else if (panel.mode === 'edit') setPanel({ mode: 'detail', contact: panel.contact });
      else if (panel.mode !== 'empty') closePanel();
    },
    { skipWhenEditable: false },
  );

  // ── Render ────────────────────────────────────────────────────────────────

  if (abQuery.data && abQuery.data.length === 0) {
    return <NoAddressBooksState />;
  }

  const showMultiPanel = isMultiSelect;
  const showDetailPanel =
    !isMultiSelect &&
    (panel.mode === 'create' ||
      panel.mode === 'edit' ||
      (panel.mode === 'detail' && !!selectedContact));

  const detailContent = (
    <>
      {panel.mode === 'create' && (
        <>
          <AccentBar color={addressBookById.get(createAbId || defaultAbId())?.color ?? null} />
          <PaneHeader title="New contact" onClose={closePanel} />
          <div className="flex-1 overflow-hidden">
            <ContactEditForm
              key={draftKey}
              initial={emptyContactJson()}
              addressBooks={addressBooks}
              selectedAddressBookId={createAbId || defaultAbId()}
              onAddressBookChange={setCreateAbId}
              onSave={(data) => {
                const abId = createAbId || defaultAbId();
                createMutation.mutate({ abId, data });
              }}
              onCancel={closePanel}
              saving={createMutation.isPending}
              tagSuggestions={allTags}
            />
          </div>
        </>
      )}

      {panel.mode === 'edit' && (
        <>
          <AccentBar
            color={addressBookById.get(editAbId || panel.contact.addressBookId)?.color ?? null}
          />
          <PaneHeader
            title="Edit contact"
            onClose={() => setPanel({ mode: 'detail', contact: panel.contact })}
          />
          <div className="flex-1 overflow-hidden">
            <ContactEditForm
              initial={panel.contact.data}
              addressBooks={addressBooks}
              selectedAddressBookId={editAbId || panel.contact.addressBookId}
              onAddressBookChange={setEditAbId}
              onSave={(data) => {
                const targetAbId = editAbId || panel.contact.addressBookId;
                if (targetAbId !== panel.contact.addressBookId) {
                  moveMutation.mutate({ contact: panel.contact, data, newAbId: targetAbId });
                } else {
                  updateMutation.mutate({ contact: panel.contact, data });
                }
              }}
              onCancel={() => setPanel({ mode: 'detail', contact: panel.contact })}
              saving={updateMutation.isPending || moveMutation.isPending}
              tagSuggestions={allTags}
            />
          </div>
        </>
      )}

      {panel.mode === 'detail' && selectedContact && (
        <ContactDetail
          contact={selectedContact}
          addressBook={addressBookById.get(selectedContact.addressBookId) ?? null}
          onEdit={() => handleEdit(selectedContact)}
          onDelete={() => setDeleteTarget(selectedContact)}
          onExport={() => exportContact(selectedContact)}
          onClose={closePanel}
          onTagClick={(tag) => setTagFilter([tag])}
        />
      )}
    </>
  );

  const multiPanel = (
    <MultiContactPanel
      contacts={selectedContacts}
      addressBooks={addressBooks}
      moving={bulkMoveMutation.isPending}
      deleting={bulkDeleteMutation.isPending}
      editing={bulkEditMutation.isPending}
      merging={mergeMutation.isPending}
      onBack={clearSelection}
      onMerge={() => setShowMerge(true)}
      onExport={exportSelection}
      onMove={(abId) => bulkMoveMutation.mutate({ contacts: selectedContacts, newAbId: abId })}
      onDelete={() => setShowBulkDelete(true)}
      onEdit={(field, op) => setBulkEdit({ field: field ?? 'organization', op })}
      onTagClick={(tag) => setTagFilter([tag])}
      onClear={(field) =>
        bulkEditMutation.mutate({ contacts: selectedContacts, config: { field, op: 'clear' } })
      }
      onClickContact={(c) => {
        clearSelection();
        handleSelectContact(c);
      }}
    />
  );

  const resizeHandle = (width: number, setWidth: (w: number) => void) => (
    <div
      className="w-1 shrink-0 cursor-col-resize hover:bg-primary/40 active:bg-primary/60 transition-colors"
      onMouseDown={(e) => startResize(e, width, setWidth)}
      title="Drag to resize"
    />
  );

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Toolbar — full width */}
      <div className="flex items-center gap-2 px-4 py-2 border-b border-border shrink-0 flex-wrap">
        <button
          onClick={handleNewContact}
          disabled={addressBooks.length === 0}
          className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 shrink-0"
        >
          <Plus className="h-3.5 w-3.5" />
          New contact
        </button>

        <ToolbarPrimaryEnd>
          <div className="relative w-40 shrink-0 md:w-auto md:flex-1 md:min-w-40 md:max-w-72">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
            <input
              ref={searchRef}
              type="search"
              placeholder="Search contacts…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-primary/50"
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Sort — on a phone it lives in the menu instead */}
          <div className="hidden md:flex items-center gap-2">
            <select
              value={contactSort.sortBy}
              onChange={(e) =>
                updateContactSort({ ...contactSort, sortBy: e.target.value as SortBy })
              }
              aria-label="Sort by"
              className="text-sm rounded-md border border-input bg-background px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary/50"
            >
              {SORT_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <SortDirButton sort={contactSort} onChange={updateContactSort} />
            <TagFilterButton allTags={allTags} selected={tagFilter} onChange={setTagFilter} />
          </div>

          <div className="md:ml-auto">
            <button
              ref={viewMenuButtonRef}
              type="button"
              onClick={() => setViewMenuOpen((o) => !o)}
              aria-label="More options"
              aria-haspopup="menu"
              aria-expanded={viewMenuOpen}
              title="More options"
              className="flex h-[34px] items-center justify-center rounded-md border border-input bg-background px-2 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {viewMenuOpen && (
              <ViewMenu
                anchorRef={viewMenuButtonRef}
                showSort={isMobile}
                showColumns={!isMobile}
                sort={contactSort}
                onSort={updateContactSort}
                tags={allTags}
                tagFilter={tagFilter}
                onTagFilter={setTagFilter}
                columns={contactColumns}
                onColumns={updateContactColumns}
                widthsSet={Object.keys(columnWidths).length > 0}
                onResetWidths={() => setColumnWidths({})}
                subtitleField={contactSubtitleField}
                importBooks={visibleAddressBooks.length ? visibleAddressBooks : addressBooks}
                exportBooks={visibleAddressBooks}
                importDisabled={importMutation.isPending}
                onImport={(ab) => {
                  importTargetRef.current = ab.id;
                  importFileRef.current?.click();
                }}
                onExport={(ab) => handleExport(ab)}
                onClose={() => setViewMenuOpen(false)}
              />
            )}
            <input
              ref={importFileRef}
              type="file"
              accept=".vcf,text/vcard"
              className="hidden"
              onChange={handleImportFile}
            />
          </div>
        </ToolbarPrimaryEnd>
      </div>

      {/* Content row: list + detail/multi-select panel */}
      <div className="relative flex flex-1 overflow-hidden min-h-0">
        <div
          className={cn(
            '@container flex flex-col h-full overflow-hidden flex-1 min-w-75',
            (showDetailPanel || showMultiPanel) && isMobile && 'hidden',
          )}
        >
          {/* Selection bar, or the count */}
          {!isLoadingContacts &&
            (isMultiSelect ? (
              <div className="flex items-center gap-2 px-3 py-1.5 bg-primary/5 border-b border-border shrink-0">
                <span className="text-xs text-muted-foreground flex-1">
                  {selectedIds.size} selected
                </span>
                <button
                  onClick={() => setSelectedIds(new Set(filtered.map((c) => c.id)))}
                  className="text-xs text-primary hover:underline transition-colors"
                >
                  All
                </button>
                <span className="text-muted-foreground/40 text-xs">·</span>
                <button
                  onClick={clearSelection}
                  className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                >
                  None
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground border-b border-border shrink-0">
                <span className="shrink-0">
                  {filtered.length} {filtered.length === 1 ? 'contact' : 'contacts'}
                </span>
                {/* Says why the list is short, wherever the filter was set. */}
                {tagFilter.length > 0 && (
                  <>
                    <span className="truncate">
                      · Tagged{' '}
                      {tagFilter.map((t) => (t === NONE_TAG ? '(no tags)' : t)).join(' or ')}
                    </span>
                    <button
                      onClick={() => setTagFilter([])}
                      className="shrink-0 text-primary hover:underline"
                    >
                      Clear
                    </button>
                  </>
                )}
              </div>
            ))}

          <div className="flex flex-1 min-h-0">
            <div ref={listScrollRef} className="relative flex-1 overflow-y-auto">
              {isLoadingContacts && <LoadingSkeleton />}

              {!isLoadingContacts && filtered.length > 0 && listColumns.length > 0 && (
                <ColumnHeaders
                  columns={listColumns}
                  widths={columnWidths}
                  onWidth={setColumnWidth}
                  onMove={(col, before) =>
                    updateContactColumns(moveColumn(contactColumns, col, before))
                  }
                  sort={contactSort}
                  onSort={updateContactSort}
                />
              )}

              {!isLoadingContacts && filtered.length === 0 && (
                <div className="flex flex-col items-center justify-center h-full gap-2 text-muted-foreground px-4 text-center">
                  <UserRound className="h-8 w-8 opacity-40" />
                  <p className="text-sm">
                    {search || tagFilter.length
                      ? 'No matching contacts.'
                      : 'No contacts yet. Create your first one.'}
                  </p>
                </div>
              )}

              {groups.map(([letter, contacts]) => (
                <div key={letter} data-group={letter}>
                  {/* By phone the list has no headings, bar "No phone" */}
                  {letter && (
                    <div
                      className={cn(
                        'sticky top-0 z-10 px-3 py-1 text-xs font-semibold text-muted-foreground bg-background/90 backdrop-blur-sm border-b border-border/50',
                        // Below the column headers, when they show.
                        listColumns.length > 0 && '@2xl:top-7',
                      )}
                    >
                      {letter}
                    </div>
                  )}
                  {contacts.map((c) => (
                    <ContactListItem
                      key={c.id}
                      contact={c}
                      selected={c.id === selectedId && showDetailPanel}
                      isChecked={selectedIds.has(c.id)}
                      isMultiSelect={isMultiSelect}
                      quickActions={contactQuickActions === 'on'}
                      subtitleField={contactSubtitleField}
                      columns={listColumns}
                      widths={columnWidths}
                      columnCtx={columnCtx}
                      terms={terms}
                      hit={hits.get(c.id)}
                      addressBooks={addressBooks}
                      addressBookColor={addressBookById.get(c.addressBookId)?.color ?? null}
                      onOpen={() => handleSelectContact(c)}
                      onEdit={() => handleEdit(c)}
                      onToggleSelect={(shift) => toggleSelect(c.id, shift)}
                      onExport={() => exportContact(c)}
                      onMove={(abId) =>
                        moveMutation.mutate({ contact: c, data: c.data, newAbId: abId })
                      }
                      onDelete={() => setDeleteTarget(c)}
                      onDragStart={() => startContactDrag(c)}
                      onDragEnd={endDrag}
                    />
                  ))}
                </div>
              ))}
            </div>
            {!isLoadingContacts &&
              groups.length > 1 &&
              listOverflows &&
              sortHasRail(contactSort.sortBy) && (
                <AlphabetRail entries={rail} onJump={jumpToGroup} />
              )}
          </div>
        </div>

        {/* Multi-select panel */}
        {showMultiPanel &&
          (isMobile ? (
            <div className="absolute inset-0 z-20 flex flex-col bg-background">{multiPanel}</div>
          ) : (
            <div
              className="flex shrink-0 min-w-0"
              style={{ width: multiWidth, maxWidth: 'calc(100% - 20rem)' }}
            >
              {resizeHandle(multiWidth, setMultiWidth)}
              {multiPanel}
            </div>
          ))}

        {/* Detail / edit panel */}
        {showDetailPanel &&
          (isMobile ? (
            <div className="absolute inset-0 z-10 flex flex-col h-full overflow-hidden bg-background">
              {detailContent}
            </div>
          ) : (
            <div
              className="flex shrink-0 min-w-0"
              style={{ width: detailWidth, maxWidth: 'calc(100% - 20rem)' }}
            >
              {resizeHandle(detailWidth, setDetailWidth)}
              <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden bg-background border-l border-border">
                {detailContent}
              </div>
            </div>
          ))}
      </div>

      {deleteTarget && (
        <DeleteContactDialog
          contact={deleteTarget}
          onConfirm={() => deleteMutation.mutate(deleteTarget)}
          onCancel={() => setDeleteTarget(null)}
          deleting={deleteMutation.isPending}
        />
      )}

      {showBulkDelete && (
        <BulkDeleteDialog
          count={selectedIds.size}
          onConfirm={() => bulkDeleteMutation.mutate(selectedContacts)}
          onCancel={() => setShowBulkDelete(false)}
          deleting={bulkDeleteMutation.isPending}
        />
      )}

      {bulkEdit !== null && (
        <BulkEditModal
          count={selectedIds.size}
          initialField={bulkEdit.field}
          initialOp={bulkEdit.op}
          onApply={(config) => bulkEditMutation.mutate({ contacts: selectedContacts, config })}
          onCancel={() => setBulkEdit(null)}
          applying={bulkEditMutation.isPending}
          tagSuggestions={allTags}
        />
      )}

      {showMerge && selectedContacts.length === 2 && (
        <MergeContactsModal
          contacts={selectedContacts as [Contact, Contact]}
          merging={mergeMutation.isPending}
          onConfirm={(mergedData, primary, secondary) =>
            mergeMutation.mutate({ primary, secondary, mergedData })
          }
          onCancel={() => setShowMerge(false)}
        />
      )}

      <Toast toast={toast} onDismiss={dismissToast} />
    </div>
  );
}

// ── List item ─────────────────────────────────────────────────────────────────

function ContactListItem({
  contact,
  selected,
  isChecked,
  isMultiSelect,
  quickActions,
  subtitleField,
  columns,
  widths,
  columnCtx,
  terms,
  hit,
  addressBooks,
  addressBookColor,
  onOpen,
  onEdit,
  onToggleSelect,
  onExport,
  onMove,
  onDelete,
  onDragStart,
  onDragEnd,
}: {
  contact: Contact;
  selected: boolean;
  isChecked: boolean;
  isMultiSelect: boolean;
  quickActions: boolean;
  subtitleField: ContactSubtitleField;
  columns: ContactColumn[];
  widths: ColumnWidths;
  columnCtx: ColumnContext;
  terms: string[];
  hit?: SearchHit;
  addressBooks: AddressBook[];
  addressBookColor: string | null;
  onOpen: () => void;
  onEdit: () => void;
  onToggleSelect: (shift: boolean) => void;
  onExport: () => void;
  onMove: (abId: string) => void;
  onDelete: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const [menu, setMenu] = useState<'closed' | 'main' | 'move'>('closed');
  const actionsRef = useRef<HTMLButtonElement>(null);
  const subtitle = contactField(contact, subtitleField);
  const actionable = quickActions && !isMultiSelect;
  // A quick action hides from the width at which its column appears, where the
  // cell itself opens it; a fax in the phone column can't stand in for Call.
  const emailCol = columns.indexOf('email');
  const phoneCol = columns.indexOf('phone');
  const phoneColCalls = contactField(contact, 'phone') === callablePhone(contact);
  const hitColumn = hit?.field ? columns.indexOf(SEARCH_COLUMN[hit.field] as ContactColumn) : -1;

  // Shift-click, or any click while selecting, checks the row, as in Notes and Tasks.
  const activate = (shift: boolean) => {
    if (shift || isMultiSelect) onToggleSelect(shift);
    else onOpen();
  };
  const closeMenu = () => setMenu('closed');

  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      data-uid={contact.id}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onClick={(e) => activate(e.shiftKey)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate(e.shiftKey);
        }
      }}
      className={cn(
        'group relative w-full flex items-center gap-3 px-3 py-2.5 text-left transition-colors',
        'cursor-grab active:cursor-grabbing outline-none focus-visible:ring-2 focus-visible:ring-ring',
        isChecked ? 'bg-primary/10' : selected ? 'bg-primary/5' : 'hover:bg-muted',
      )}
    >
      {/* Avatar with checkbox overlay — no layout shift */}
      <div className="relative shrink-0 h-8 w-8">
        <div
          className={cn('transition-opacity', isChecked ? 'opacity-30' : 'group-hover:opacity-30')}
        >
          <Avatar contact={contact} size="sm" addressBookColor={addressBookColor} />
        </div>
        <label
          className={cn(
            'absolute inset-0 flex items-center justify-center rounded-full cursor-pointer transition-opacity',
            isChecked || isMultiSelect ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
          onClick={(e) => e.stopPropagation()}
        >
          <input
            type="checkbox"
            checked={isChecked}
            aria-label={`Select ${displayName(contact)}`}
            onChange={() => onToggleSelect(false)}
            onClick={(e) => {
              // A shift-click on the box selects a range, like one on the row.
              if (e.shiftKey) {
                e.preventDefault();
                onToggleSelect(true);
              }
            }}
            className="h-4 w-4 cursor-pointer accent-primary"
          />
        </label>
      </div>

      <div
        className={cn('min-w-0 flex-1 flex items-center gap-2', nameWidthClass(widths))}
        style={nameWidthStyle(widths)}
      >
        <div className="min-w-0 flex-1">
          <p
            className={cn(
              'text-sm font-medium truncate',
              selected && !isChecked ? 'text-primary' : 'text-foreground',
            )}
          >
            <Highlight text={displayName(contact)} terms={terms} />
          </p>
          {subtitle && (
            <p className="text-xs text-muted-foreground truncate">
              <Highlight text={subtitle} terms={terms} />
            </p>
          )}
          {/* Where a search matched, when the row doesn't show that field: hidden
            from the width at which the field's own column appears. */}
          {hit?.text && (
            <p
              className={cn(
                'text-xs text-muted-foreground truncate',
                hitColumn >= 0 && COLUMN_HIDE_FROM[hitColumn],
              )}
            >
              <span className="text-muted-foreground/70">{hit.label}: </span>
              <Highlight text={hit.text} terms={terms} />
            </p>
          )}
        </div>
        {actionable && (
          <QuickActions
            contact={contact}
            hideEmail={emailCol >= 0 ? COLUMN_HIDE_FROM[emailCol] : undefined}
            hideCall={phoneCol >= 0 && phoneColCalls ? COLUMN_HIDE_FROM[phoneCol] : undefined}
          />
        )}
      </div>

      {columns.map((col, i) => (
        <p
          key={col}
          className={cn(
            'shrink-0 truncate text-xs text-muted-foreground',
            !widths[col] && COLUMN_WIDTHS[col],
            COLUMN_BREAKPOINTS[i],
          )}
          style={widths[col] ? { width: widths[col] } : undefined}
        >
          <ColumnCell
            contact={contact}
            column={col}
            value={columnValue(contact, col, columnCtx)}
            terms={terms}
            actionable={actionable}
          />
        </p>
      ))}

      {/* Per-row actions — shown on hover, as on note cards. While selecting, an
          empty cell of the same width keeps the columns under their headers. */}
      {widths.name !== undefined && <div className="hidden @2xl:block flex-1" />}
      {isMultiSelect && <div className="w-5 shrink-0" />}
      {!isMultiSelect && (
        <div
          className={cn(
            'relative w-5 shrink-0 transition-opacity',
            menu === 'closed' && 'opacity-0 group-hover:opacity-100 focus-within:opacity-100',
          )}
        >
          <button
            ref={actionsRef}
            type="button"
            aria-label="Contact actions"
            onClick={(e) => {
              e.stopPropagation();
              setMenu((m) => (m === 'closed' ? 'main' : 'closed'));
            }}
            className="rounded p-0.5 text-muted-foreground/60 hover:text-muted-foreground hover:bg-muted transition-colors"
          >
            <MoreVertical className="h-4 w-4" />
          </button>
          {menu === 'move' && (
            <AddressBookMenu
              anchorRef={actionsRef}
              title="Move to"
              addressBooks={addressBooks}
              disabledId={contact.addressBookId}
              onPick={(ab) => onMove(ab.id)}
              onBack={() => setMenu('main')}
              onClose={closeMenu}
            />
          )}
          {menu === 'main' && (
            <PopoverMenu anchorRef={actionsRef} onClose={closeMenu}>
              <MenuItem
                onClick={() => {
                  closeMenu();
                  onEdit();
                }}
              >
                Edit
              </MenuItem>
              <MenuItem
                onClick={() => {
                  closeMenu();
                  onToggleSelect(false);
                }}
              >
                Select
              </MenuItem>
              <MenuItem
                onClick={() => {
                  closeMenu();
                  onExport();
                }}
              >
                Export
              </MenuItem>
              {addressBooks.length > 1 && (
                <MenuItem onClick={() => setMenu('move')}>Move to…</MenuItem>
              )}
              <div className="border-t border-border my-1" />
              <MenuItem
                destructive
                onClick={() => {
                  closeMenu();
                  onDelete();
                }}
              >
                Delete
              </MenuItem>
            </PopoverMenu>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Email and Call for a row, at the end of its name cell so the columns stay put.
 * Shown on hover, or while the row has keyboard focus so Tab can reach them; never
 * on a touch screen, where a tap opens the contact and its detail has both.
 */
function QuickActions({
  contact,
  hideEmail,
  hideCall,
}: {
  contact: Contact;
  /** Classes that hide a button where its column shows. */
  hideEmail?: string;
  hideCall?: string;
}) {
  const email = preferredValue(contact.data.emails);
  const phone = callablePhone(contact);
  if (!email && !phone) return null;
  const name = displayName(contact);
  const button =
    'rounded p-1 text-muted-foreground hover:text-foreground hover:bg-background transition-colors';
  return (
    // The clicks are the links'; they mustn't also open the row.
    <div
      className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex pointer-coarse:hidden!"
      onClick={(e) => e.stopPropagation()}
    >
      {email && (
        <a
          href={`mailto:${email}`}
          draggable={false}
          title={`Email ${email}`}
          aria-label={`Email ${name}`}
          className={cn(button, hideEmail)}
        >
          <Mail className="h-3.5 w-3.5" />
        </a>
      )}
      {phone && (
        <a
          href={phoneHref('tel', phone)}
          draggable={false}
          title={`Call ${phone}`}
          aria-label={`Call ${name}`}
          className={cn(button, hideCall)}
        >
          <Phone className="h-3.5 w-3.5" />
        </a>
      )}
    </div>
  );
}

/**
 * A list cell's value. With quick actions on, an email opens the mail app and a
 * number that isn't a fax offers Call and Message, as in the contact's detail.
 */
function ColumnCell({
  contact,
  column,
  value,
  terms,
  actionable,
}: {
  contact: Contact;
  column: ContactColumn;
  value: string;
  terms: string[];
  actionable: boolean;
}) {
  const text = <Highlight text={value} terms={terms} />;
  if (!actionable || !value) return text;
  const cell = 'block w-fit max-w-full truncate text-left hover:text-foreground hover:underline';
  if (column === 'email') {
    return (
      <a
        href={`mailto:${value}`}
        draggable={false}
        title={`Email ${value}`}
        onClick={stopBubbling}
        className={cell}
      >
        {text}
      </a>
    );
  }
  if (column === 'phone' && value === callablePhone(contact)) {
    return (
      <PhoneCell value={value} className={cell}>
        {text}
      </PhoneCell>
    );
  }
  return text;
}

function PhoneCell({
  value,
  className,
  children,
}: {
  value: string;
  className: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  const item = 'flex w-full items-center gap-2 px-3 py-1.5 hover:bg-muted';
  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={`Call or message ${value}`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        className={className}
      >
        {children}
      </button>
      {open && (
        <PopoverMenu anchorRef={ref} onClose={close} width="w-36">
          <a role="menuitem" href={phoneHref('tel', value)} onClick={close} className={item}>
            <Phone className="h-4 w-4 text-muted-foreground" />
            Call
          </a>
          <a role="menuitem" href={phoneHref('sms', value)} onClick={close} className={item}>
            <MessageSquare className="h-4 w-4 text-muted-foreground" />
            Message
          </a>
        </PopoverMenu>
      )}
    </>
  );
}

/**
 * A menu under its trigger, portalled and fixed (floating.ts) so the list's sticky
 * letter headers and later rows can't paint over it. A press outside or Esc closes
 * it; its clicks don't reach the row behind it.
 */
function PopoverMenu({
  anchorRef,
  onClose,
  width = 'w-48',
  children,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  width?: string;
  children: React.ReactNode;
}) {
  const popRef = useRef<HTMLDivElement>(null);
  useAnchoredPosition(anchorRef, popRef);
  useOutsidePress([popRef, anchorRef], onClose);
  useEffect(() => {
    // Capture on window, ahead of the page's own Esc (which closes the panel).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return createPortal(
    <div
      ref={popRef}
      role="menu"
      style={{ visibility: 'hidden' }}
      className={cn(
        'fixed left-0 top-0 rounded-md border border-border bg-background shadow-lg py-1 text-sm',
        width,
        FLOATING_Z,
      )}
      onClick={stopBubbling}
    >
      {children}
    </div>,
    document.body,
  );
}

function MenuItem({
  onClick,
  destructive = false,
  children,
}: {
  onClick: () => void;
  destructive?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn(
        'w-full px-3 py-1.5 text-left',
        destructive ? 'text-destructive hover:bg-destructive/10' : 'hover:bg-muted',
      )}
    >
      {children}
    </button>
  );
}

/** A dropdown listing address books, each with its colour. */
function AddressBookMenu({
  anchorRef,
  title,
  addressBooks,
  disabledId,
  onPick,
  onBack,
  onClose,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  title: string;
  addressBooks: AddressBook[];
  disabledId?: string;
  onPick: (ab: AddressBook) => void;
  onBack?: () => void;
  onClose: () => void;
}) {
  return (
    <PopoverMenu anchorRef={anchorRef} onClose={onClose}>
      <div className="flex items-center gap-1.5 px-2 py-1 border-b border-border mb-1">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
        )}
        <span className="text-xs text-muted-foreground">{title}</span>
      </div>
      {addressBooks.map((ab) => (
        <button
          key={ab.id}
          type="button"
          role="menuitem"
          disabled={ab.id === disabledId}
          onClick={() => {
            onClose();
            onPick(ab);
          }}
          className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-muted truncate disabled:opacity-40 disabled:cursor-default"
        >
          <span
            className="h-2.5 w-2.5 rounded-full shrink-0"
            style={{ backgroundColor: ab.color || '#6C757D' }}
          />
          {ab.displayName}
        </button>
      ))}
    </PopoverMenu>
  );
}

/** The list column that shows a search field, if one does. */
const SEARCH_COLUMN: Partial<Record<SearchField, ContactColumn>> = {
  nickname: 'nickname',
  organization: 'organization',
  title: 'title',
  email: 'email',
  phone: 'phone',
  tags: 'categories',
};

// Hides a row's "matched" line from the width at which the nth column appears
// (COLUMN_BREAKPOINTS), where that column shows the match itself.
const COLUMN_HIDE_FROM = [
  '@2xl:hidden',
  '@3xl:hidden',
  '@4xl:hidden',
  '@5xl:hidden',
  '@6xl:hidden',
  '@7xl:hidden',
  '@[88rem]:hidden',
  '@[96rem]:hidden',
  '@[104rem]:hidden',
];

/** `text` with the search's words marked. */
function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length || !text) return <>{text}</>;
  return (
    <>
      {highlightParts(text, terms).map((part, i) =>
        part.match ? (
          // Index key: the parts are derived from the text and never reorder.
          // eslint-disable-next-line @eslint-react/no-array-index-key
          <mark key={i} className="rounded-[2px] bg-amber-200/70 text-inherit dark:bg-amber-400/30">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

/**
 * Labels over the list's columns. Inside the scrolling list, sticky, so they line up
 * with the rows whatever width the scrollbar takes; shown from the width at which
 * the first column appears. Spacers match the row's avatar and actions cells.
 *
 * Dragging a label moves its column; the ⋯ menu does the same from the keyboard.
 */
function ColumnHeaders({
  columns,
  widths,
  onWidth,
  onMove,
  sort,
  onSort,
}: {
  columns: ContactColumn[];
  widths: ColumnWidths;
  sort: ContactSortSettings;
  onSort: (sort: ContactSortSettings) => void;
  /** A new width for a column or the name, in px; null puts back the default. */
  onWidth: (key: ContactColumn | 'name', px: number | null) => void;
  onMove: (col: ContactColumn, before: ContactColumn | null) => void;
}) {
  const [dragging, setDragging] = useState<ContactColumn | null>(null);
  // A column being resized isn't draggable, so resizing can't start a reorder.
  const [resizing, setResizing] = useState<ContactColumn | 'name' | null>(null);
  // The cell under the pointer and the edge the column would go to.
  const [over, setOver] = useState<{ index: number; side: 'left' | 'right' } | null>(null);

  const reset = () => {
    setDragging(null);
    setOver(null);
  };
  // Where a drop would put the column, as an index into `columns`; null if nowhere new.
  const target = (): number | null => {
    if (!dragging || !over) return null;
    const t = over.side === 'left' ? over.index : over.index + 1;
    const from = columns.indexOf(dragging);
    return t === from || t === from + 1 ? null : t;
  };
  const shown = target() !== null ? over : null;

  // Only our own drags: a contact row dragged across the header is not a column.
  const dragOver = (e: React.DragEvent, index: number, side: 'left' | 'right') => {
    if (!dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (over?.index !== index || over.side !== side) setOver({ index, side });
  };
  const drop = (e: React.DragEvent) => {
    e.preventDefault();
    const t = target();
    if (dragging && t !== null) onMove(dragging, columns[t] ?? null);
    reset();
  };

  return (
    <div
      data-column-headers
      className="group/headers sticky top-0 z-20 hidden @2xl:flex h-7 items-center gap-3 px-3 text-xs font-medium text-muted-foreground bg-background border-b border-border"
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
      }}
    >
      <span className="w-8 shrink-0" />
      {/* Dropping on the name puts the column first. */}
      <span
        className={cn('relative min-w-0 flex-1', nameWidthClass(widths))}
        style={nameWidthStyle(widths)}
        onDragOver={(e) => dragOver(e, 0, 'left')}
        onDrop={drop}
      >
        <HeaderLabel
          label="Name"
          sort={sort}
          active={sort.sortBy === 'first' || sort.sortBy === 'last'}
          onSort={() => onSort(headerSort(sort, 'name'))}
        />
        <ResizeHandle
          label="Name"
          width={widths.name}
          limits={WIDTH_LIMITS.name}
          onResize={(px) => onWidth('name', px)}
          onReset={() => onWidth('name', null)}
          onActive={(on) => setResizing(on ? 'name' : null)}
        />
      </span>
      {columns.map((col, i) => (
        <span
          key={col}
          data-column={col}
          draggable={resizing !== col}
          title={isSortable(col) ? undefined : 'Drag to reorder'}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            // A private type, so a drop on a text field doesn't paste the label.
            e.dataTransfer.setData('application/x-dave-column', col);
            setDragging(col);
          }}
          onDragEnd={reset}
          onDragOver={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            dragOver(e, i, e.clientX < box.left + box.width / 2 ? 'left' : 'right');
          }}
          onDrop={drop}
          className={cn(
            'relative shrink-0 cursor-grab active:cursor-grabbing',
            !widths[col] && COLUMN_WIDTHS[col],
            COLUMN_BREAKPOINTS[i],
            dragging === col && 'opacity-40',
          )}
          style={widths[col] ? { width: widths[col] } : undefined}
        >
          {isSortable(col) ? (
            <HeaderLabel
              label={COLUMN_LABELS[col]}
              sort={sort}
              active={sort.sortBy === col}
              draggable
              onSort={() => onSort(headerSort(sort, col))}
            />
          ) : (
            <span className="block truncate">{COLUMN_LABELS[col]}</span>
          )}
          <ResizeHandle
            label={COLUMN_LABELS[col]}
            width={widths[col]}
            limits={WIDTH_LIMITS.column}
            onResize={(px) => onWidth(col, px)}
            onReset={() => onWidth(col, null)}
            onActive={(on) => setResizing(on ? col : null)}
          />
          {shown?.index === i && (
            <span
              className={cn(
                'absolute -inset-y-1 w-0.5 rounded bg-primary',
                shown.side === 'left' ? '-left-2' : '-right-2',
              )}
            />
          )}
        </span>
      ))}
      {widths.name !== undefined && <span className="hidden @2xl:block flex-1" />}
      <span
        className="w-5 shrink-0"
        onDragOver={(e) => dragOver(e, columns.length - 1, 'right')}
        onDrop={drop}
      />
    </div>
  );
}

/**
 * A header's label, which sorts by its field (or reverses the sort) when clicked.
 * A span, not a button: a button inside a draggable header stops Firefox from
 * starting the drag that reorders it.
 */
function HeaderLabel({
  label,
  sort,
  active,
  draggable,
  onSort,
}: {
  label: string;
  sort: ContactSortSettings;
  active: boolean;
  draggable?: boolean;
  onSort: () => void;
}) {
  const dir = sortDirLabels(sort.sortBy)[sort.sortDir];
  const Arrow = sort.sortDir === 'asc' ? ArrowUp : ArrowDown;
  const drag = draggable ? ', drag to reorder' : '';
  return (
    <span
      role="button"
      tabIndex={0}
      onClick={onSort}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        onSort();
      }}
      aria-label={active ? `${label}, sorted ${spoken(dir)}` : `Sort by ${label}`}
      title={active ? `${dir} — click to reverse${drag}` : `Click to sort by ${label}${drag}`}
      className={cn(
        'flex max-w-full items-center gap-1 rounded cursor-pointer outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
        active && 'text-foreground',
      )}
    >
      <span className="truncate">{label}</span>
      {active && <Arrow className="h-3 w-3 shrink-0" aria-hidden />}
    </span>
  );
}

/**
 * The name cell takes the spare room until it's given a width. A width applies
 * only once the columns show (@2xl), and the cell may still shrink below it when
 * the columns need the room; a spacer before the actions takes what's left.
 */
function nameWidthClass(widths: ColumnWidths): string | false {
  return widths.name !== undefined && '@2xl:grow-0 @2xl:basis-(--name-width)';
}

function nameWidthStyle(widths: ColumnWidths): React.CSSProperties | undefined {
  return widths.name !== undefined
    ? ({ '--name-width': `${widths.name}px` } as React.CSSProperties)
    : undefined;
}

/**
 * The divider in the gap after a header: drag to resize, double-click to reset,
 * or focus it and use the arrow keys.
 */
function ResizeHandle({
  label,
  width,
  limits,
  onResize,
  onReset,
  onActive,
}: {
  label: string;
  width: number | undefined;
  limits: readonly [number, number];
  onResize: (px: number) => void;
  onReset: () => void;
  onActive: (active: boolean) => void;
}) {
  const startRef = useRef<{ x: number; width: number } | null>(null);
  const rendered = (el: HTMLElement) => el.parentElement?.getBoundingClientRect().width ?? 0;
  const end = () => {
    startRef.current = null;
    onActive(false);
  };
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label}`}
      aria-valuenow={width}
      aria-valuemin={limits[0]}
      aria-valuemax={limits[1]}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      draggable={false}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // Not a drag of the header it sits in, nor a text selection.
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        // From the rendered width, which may differ from the stored one.
        startRef.current = { x: e.clientX, width: rendered(e.currentTarget) };
        onActive(true);
      }}
      onPointerMove={(e) => {
        if (startRef.current) onResize(startRef.current.width + e.clientX - startRef.current.x);
      }}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        end();
      }}
      onPointerCancel={end}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        onResize((width ?? rendered(e.currentTarget)) + (e.key === 'ArrowRight' ? 16 : -16));
      }}
      className="group/resize absolute -top-1.5 -bottom-1.5 -right-3 z-10 flex w-3 cursor-col-resize touch-none justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="w-px bg-border opacity-0 transition-opacity group-hover/headers:opacity-100 group-hover/resize:bg-primary group-focus-visible/resize:bg-primary group-focus-visible/resize:opacity-100" />
    </span>
  );
}

// ── Toolbar: sort and the options menu ───────────────────────────────────────

// Every column but tags can be sorted by, whether or not it's shown: on a phone
// there are no columns, and a sort shouldn't change when its column is hidden.
const SORT_OPTIONS: [SortBy, string][] = [
  ['last', 'Last name'],
  ['first', 'First name'],
  ...(
    [
      'organization',
      'email',
      'phone',
      'title',
      'nickname',
      'city',
      'birthday',
      'addressBook',
    ] as const
  ).map((col): [SortBy, string] => [col, COLUMN_LABELS[col]]),
];

const isSortable = (col: ContactColumn): col is ContactColumn & SortBy =>
  (SORT_BY as readonly string[]).includes(col);

/** The two directions, as the list runs: A → Z for text, Jan → Dec or 0 → 9 for numbers. */
function sortDirLabels(sortBy: SortBy): { asc: string; desc: string } {
  if (sortBy === 'birthday') return { asc: 'Jan → Dec', desc: 'Dec → Jan' };
  if (sortIsNumeric(sortBy)) return { asc: '0 → 9', desc: '9 → 0' };
  return { asc: 'A → Z', desc: 'Z → A' };
}

/** A direction label as words, for a screen reader: "A to Z". */
const spoken = (label: string) => label.replace(' → ', ' to ');

/**
 * What a header click does: sort by that field, or reverse the sort if it's the
 * one already in use. The Name header sorts by last name unless a name sort is on.
 */
function headerSort(sort: ContactSortSettings, by: SortBy | 'name'): ContactSortSettings {
  const active =
    by === 'name' ? sort.sortBy === 'first' || sort.sortBy === 'last' : sort.sortBy === by;
  if (active) return { ...sort, sortDir: sort.sortDir === 'asc' ? 'desc' : 'asc' };
  return { sortBy: by === 'name' ? 'last' : by, sortDir: 'asc' };
}

function SortDirButton({
  sort,
  onChange,
}: {
  sort: ContactSortSettings;
  onChange: (s: ContactSortSettings) => void;
}) {
  const asc = sort.sortDir === 'asc';
  const numeric = sortIsNumeric(sort.sortBy);
  const Icon = numeric ? (asc ? ArrowDown01 : ArrowUp10) : asc ? ArrowDownAZ : ArrowUpAZ;
  const label = sortDirLabels(sort.sortBy)[sort.sortDir];
  return (
    <button
      type="button"
      onClick={() => onChange({ ...sort, sortDir: asc ? 'desc' : 'asc' })}
      aria-label={`Sorted ${spoken(label)}, reverse`}
      title={`${label} — click to reverse`}
      className="flex h-7.75 items-center justify-center rounded-md border border-input bg-background px-2 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}

function MenuHeading({ children }: { children: React.ReactNode }) {
  return <p className="px-3 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">{children}</p>;
}

function MenuDivider() {
  return <div className="border-t border-border my-1" />;
}

function CheckItem({
  role,
  checked,
  onClick,
  note,
  noteTitle,
  children,
}: {
  role: 'menuitemcheckbox' | 'menuitemradio';
  checked: boolean;
  onClick: () => void;
  note?: string;
  noteTitle?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={checked}
      onClick={onClick}
      // Full width on its own, as the sort items are; in a row, flex-1 sizes it.
      className="flex w-full flex-1 min-w-0 items-center gap-2 px-3 py-1.5 text-left hover:bg-muted"
    >
      <Check className={cn('h-3.5 w-3.5 shrink-0 text-primary', !checked && 'invisible')} />
      <span className="truncate">{children}</span>
      {note && (
        <span title={noteTitle} className="ml-auto shrink-0 text-xs text-muted-foreground">
          {note}
        </span>
      )}
    </button>
  );
}

/**
 * The toolbar's ⋯ menu: the list's columns, and import and export, which are used
 * too rarely to sit in the toolbar. On a phone, where the toolbar has no room for
 * the sort controls and the list no room for columns, it holds the sort instead.
 */
function ViewMenu({
  anchorRef,
  showSort,
  showColumns,
  sort,
  onSort,
  tags,
  tagFilter,
  onTagFilter,
  columns,
  onColumns,
  widthsSet,
  onResetWidths,
  subtitleField,
  importBooks,
  exportBooks,
  importDisabled,
  onImport,
  onExport,
  onClose,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  showSort: boolean;
  showColumns: boolean;
  sort: ContactSortSettings;
  onSort: (s: ContactSortSettings) => void;
  tags: string[];
  tagFilter: string[];
  onTagFilter: (tags: string[]) => void;
  columns: ContactColumn[];
  onColumns: (c: ContactColumn[]) => void;
  /** Whether any column has a width of its own, which Reset puts back. */
  widthsSet: boolean;
  onResetWidths: () => void;
  subtitleField: ContactSubtitleField;
  importBooks: AddressBook[];
  exportBooks: AddressBook[];
  importDisabled: boolean;
  onImport: (ab: AddressBook) => void;
  onExport: (ab: AddressBook) => void;
  onClose: () => void;
}) {
  const [page, setPage] = useState<'main' | 'import' | 'export'>('main');

  if (page !== 'main') {
    const importing = page === 'import';
    return (
      <AddressBookMenu
        anchorRef={anchorRef}
        title={importing ? 'Import into' : 'Export address book'}
        addressBooks={importing ? importBooks : exportBooks}
        onPick={importing ? onImport : onExport}
        onBack={() => setPage('main')}
        onClose={onClose}
      />
    );
  }

  const unshown = CONTACT_COLUMNS.filter((col) => !columns.includes(col));
  const move = (i: number, by: -1 | 1) => {
    const next = [...columns];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    onColumns(next);
  };
  // One address book needs no picker; several open one.
  const pick = (
    books: AddressBook[],
    run: (ab: AddressBook) => void,
    next: 'import' | 'export',
  ) => {
    if (books.length === 1) {
      onClose();
      run(books[0]!);
    } else setPage(next);
  };

  return (
    <PopoverMenu anchorRef={anchorRef} onClose={onClose} width="w-64">
      {showSort && (
        <>
          <MenuHeading>Sort by</MenuHeading>
          {SORT_OPTIONS.map(([value, label]) => (
            <CheckItem
              key={value}
              role="menuitemradio"
              checked={sort.sortBy === value}
              onClick={() => onSort({ ...sort, sortBy: value })}
            >
              {label}
            </CheckItem>
          ))}
          <MenuDivider />
          {(['asc', 'desc'] as const).map((dir) => (
            <CheckItem
              key={dir}
              role="menuitemradio"
              checked={sort.sortDir === dir}
              onClick={() => onSort({ ...sort, sortDir: dir })}
            >
              {sortDirLabels(sort.sortBy)[dir]}
            </CheckItem>
          ))}
          <MenuDivider />
          {/* The toolbar's tag filter, which has no room on a phone. */}
          {(tags.length > 0 || tagFilter.length > 0) && (
            <>
              <MenuHeading>Show tags</MenuHeading>
              <div className="max-h-48 overflow-y-auto">
                {[NONE_TAG, ...tags].map((tag) => {
                  const on = tagFilter.includes(tag);
                  return (
                    <div key={tag} className="flex">
                      <CheckItem
                        role="menuitemcheckbox"
                        checked={on}
                        onClick={() =>
                          onTagFilter(on ? tagFilter.filter((t) => t !== tag) : [...tagFilter, tag])
                        }
                      >
                        {tag === NONE_TAG ? <span className="italic">(No tags)</span> : tag}
                      </CheckItem>
                    </div>
                  );
                })}
              </div>
              <MenuDivider />
            </>
          )}
        </>
      )}

      {showColumns && (
        <>
          <MenuHeading>Columns</MenuHeading>
          {columns.map((col, i) => (
            <div key={col} className="flex items-center pr-1">
              <CheckItem
                role="menuitemcheckbox"
                checked
                onClick={() => onColumns(columns.filter((c) => c !== col))}
                note={col === subtitleField ? 'Subtitle' : undefined}
                noteTitle="Shown under the name, so not repeated as a column"
              >
                {COLUMN_LABELS[col]}
              </CheckItem>
              <MoveButton
                label={`Move ${COLUMN_LABELS[col]} up`}
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </MoveButton>
              <MoveButton
                label={`Move ${COLUMN_LABELS[col]} down`}
                disabled={i === columns.length - 1}
                onClick={() => move(i, 1)}
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </MoveButton>
            </div>
          ))}
          {unshown.map((col) => (
            <div key={col} className="flex">
              <CheckItem
                role="menuitemcheckbox"
                checked={false}
                onClick={() => onColumns([...columns, col])}
              >
                {COLUMN_LABELS[col]}
              </CheckItem>
            </div>
          ))}
          {widthsSet && <MenuItem onClick={onResetWidths}>Reset column widths</MenuItem>}
          <MenuDivider />
        </>
      )}

      <IconMenuItem
        icon={Upload}
        disabled={importDisabled || importBooks.length === 0}
        onClick={() => pick(importBooks, onImport, 'import')}
      >
        {importBooks.length > 1 ? 'Import into…' : 'Import…'}
      </IconMenuItem>
      <IconMenuItem
        icon={Download}
        disabled={exportBooks.length === 0}
        onClick={() => pick(exportBooks, onExport, 'export')}
      >
        {exportBooks.length > 1 ? 'Export address book…' : 'Export address book'}
      </IconMenuItem>
    </PopoverMenu>
  );
}

function MoveButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

function IconMenuItem({
  icon: Icon,
  disabled,
  onClick,
  children,
}: {
  icon: LucideIcon;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-muted disabled:opacity-40 disabled:hover:bg-transparent"
    >
      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      {children}
    </button>
  );
}

// ── Supporting components ─────────────────────────────────────────────────────

function PaneHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border shrink-0">
      <h2 className="text-sm font-semibold text-foreground flex-1">{title}</h2>
      <button
        type="button"
        onClick={onClose}
        title="Close"
        aria-label="Close"
        className="shrink-0 p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="space-y-px py-1">
      {Array.from({ length: 8 }).map((_, i) => (
        // Index key: static skeleton placeholders.
        // eslint-disable-next-line @eslint-react/no-array-index-key
        <div key={i} className="flex items-center gap-3 px-3 py-2.5">
          <div className="h-8 w-8 rounded-full bg-muted animate-pulse shrink-0" />
          <div className="space-y-1.5 flex-1">
            <div className="h-3 rounded bg-muted animate-pulse w-3/4" />
            <div className="h-2.5 rounded bg-muted animate-pulse w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

function NoAddressBooksState() {
  return (
    <div className="flex flex-col items-center justify-center h-full text-center px-6 py-12">
      <UserRound className="h-10 w-10 text-muted-foreground/40 mb-4" />
      <h2 className="text-base font-semibold text-foreground mb-1">No address books found</h2>
      <p className="text-sm text-muted-foreground max-w-xs">
        Your account doesn&apos;t have an address book yet. Create one from the sidebar, or on your
        DAV server.
      </p>
    </div>
  );
}

// ── Multi-contact selection panel ─────────────────────────────────────────────

function MultiContactPanel({
  contacts,
  addressBooks,
  moving,
  deleting,
  editing,
  merging,
  onExport,
  onMove,
  onDelete,
  onEdit,
  onClear,
  onMerge,
  onClickContact,
  onBack,
  onTagClick,
}: {
  contacts: Contact[];
  addressBooks: AddressBook[];
  moving: boolean;
  deleting: boolean;
  editing: boolean;
  merging: boolean;
  onExport: () => void;
  onMove: (abId: string) => void;
  onDelete: () => void;
  onEdit: (field?: BulkEditFieldId, op?: BulkEditOp) => void;
  onClear: (field: 'organization' | 'title') => void;
  onMerge: () => void;
  onClickContact: (c: Contact) => void;
  onBack: () => void;
  onTagClick: (tag: string) => void;
}) {
  const [moveOpen, setMoveOpen] = useState(false);
  const moveButtonRef = useRef<HTMLButtonElement>(null);
  const busy = moving || deleting || editing || merging;
  const abById = new Map(addressBooks.map((ab) => [ab.id, ab]));
  const { contactSubtitleField } = useSettings();
  const bookIds = new Set(contacts.map((c) => c.addressBookId));
  const sharedBook = bookIds.size === 1 ? abById.get([...bookIds][0]!) : undefined;
  const tags = sharedTags(contacts);
  const anyTags = contacts.some((c) => c.data.categories.length > 0);

  return (
    <div className="bg-card flex flex-col overflow-hidden flex-1 min-w-0 border-l border-border">
      {/* Action header */}
      <div className="flex items-center px-4 py-2 border-b border-border shrink-0 gap-2">
        <button
          onClick={onBack}
          className="md:hidden shrink-0 rounded p-1 text-muted-foreground hover:bg-muted"
          aria-label="Back"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <span className="text-xs text-muted-foreground flex-1">
          {contacts.length} contact{contacts.length !== 1 ? 's' : ''} selected
        </span>
        <div className="flex items-center gap-1">
          <button
            onClick={onExport}
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
          >
            <Download className="h-3.5 w-3.5" /> Export
          </button>
          <button
            onClick={() => onEdit()}
            disabled={busy}
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted disabled:opacity-50"
          >
            <PencilLine className="h-3.5 w-3.5" /> Edit
          </button>

          {contacts.length === 2 && (
            <button
              onClick={onMerge}
              disabled={busy}
              className="flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted disabled:opacity-50"
            >
              <GitMerge className="h-3.5 w-3.5" /> Merge
            </button>
          )}

          {addressBooks.length > 1 && (
            <div className="relative">
              <button
                ref={moveButtonRef}
                onClick={() => setMoveOpen((o) => !o)}
                disabled={busy}
                className="flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted disabled:opacity-50"
              >
                Move <ChevronDown className="h-3.5 w-3.5" />
              </button>
              {moveOpen && (
                <AddressBookMenu
                  anchorRef={moveButtonRef}
                  title="Move to"
                  addressBooks={addressBooks}
                  onPick={(ab) => onMove(ab.id)}
                  onClose={() => setMoveOpen(false)}
                />
              )}
            </div>
          )}

          <button
            onClick={onDelete}
            disabled={busy}
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" /> Delete
          </button>
        </div>
      </div>

      {/* Shared values */}
      <div className="px-4 py-3 border-b border-border shrink-0 space-y-2">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          Shared
        </p>
        <SharedRow label="Address book">
          {sharedBook ? (
            <span className="flex items-center gap-1.5 text-xs min-w-0">
              <span
                className="h-2 w-2 rounded-full shrink-0"
                style={{ backgroundColor: sharedBook.color || '#6C757D' }}
              />
              <span className="truncate">{sharedBook.displayName}</span>
            </span>
          ) : (
            <span className="text-xs text-muted-foreground/60 italic">Mixed</span>
          )}
        </SharedRow>
        {(['organization', 'title'] as const).map((field) => {
          const value = sharedValue(contacts, field);
          return (
            <SharedRow
              key={field}
              label={field === 'organization' ? 'Organization' : 'Title'}
              actions={
                <>
                  <button
                    onClick={() => onEdit(field, 'set')}
                    disabled={busy}
                    className="text-xs text-primary hover:underline disabled:opacity-50"
                  >
                    Set
                  </button>
                  {value !== '' && (
                    <button
                      onClick={() => onClear(field)}
                      disabled={busy}
                      className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      Clear
                    </button>
                  )}
                </>
              }
            >
              {value ? (
                <span className="text-xs truncate">{value}</span>
              ) : (
                <span className="text-xs text-muted-foreground/60 italic">
                  {value === null ? 'Mixed' : 'None'}
                </span>
              )}
            </SharedRow>
          );
        })}
        <SharedRow
          label="Tags"
          actions={
            <>
              <button
                onClick={() => onEdit('categories', 'add')}
                disabled={busy}
                className="text-xs text-primary hover:underline disabled:opacity-50"
              >
                Add
              </button>
              {anyTags && (
                <button
                  onClick={() => onEdit('categories', 'remove')}
                  disabled={busy}
                  className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  Remove
                </button>
              )}
            </>
          }
        >
          {tags.length ? (
            <span className="flex flex-wrap gap-1 min-w-0">
              {tags.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => onTagClick(t)}
                  title={`Show contacts tagged ${t}`}
                  className="px-1.5 py-0.5 rounded text-xs bg-muted text-muted-foreground hover:bg-primary/10 hover:text-primary transition-colors"
                >
                  {t}
                </button>
              ))}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground/60 italic">
              {anyTags ? 'None shared' : 'None'}
            </span>
          )}
        </SharedRow>
      </div>

      {/* Selected contact cards */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="grid grid-cols-2 gap-2">
          {contacts.map((c) => {
            const subtitle = contactField(c, contactSubtitleField);
            const ab = abById.get(c.addressBookId);
            return (
              <button
                key={c.id}
                onClick={() => onClickContact(c)}
                className="flex items-center gap-2.5 p-3 rounded-lg border border-border text-left hover:bg-muted hover:border-primary/30 transition-colors min-w-0"
              >
                <Avatar contact={c} size="sm" addressBookColor={ab?.color ?? null} />
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm font-medium truncate">{displayName(c)}</p>
                  {subtitle && <p className="text-xs text-muted-foreground truncate">{subtitle}</p>}
                  {!sharedBook && ab && (
                    <p className="text-xs text-muted-foreground/60 truncate">{ab.displayName}</p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function SharedRow({
  label,
  actions,
  children,
}: {
  label: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-24 shrink-0 text-xs text-muted-foreground">{label}</span>
      <div className="flex-1 min-w-0 flex">{children}</div>
      {actions && <div className="flex items-center gap-1.5 shrink-0">{actions}</div>}
    </div>
  );
}
