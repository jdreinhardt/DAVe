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
} from 'lucide-react';
import {
  ToolbarFilterToggle,
  ToolbarFilterGroup,
  ToolbarPrimaryEnd,
} from '../components/ToolbarFilters';
import type { AddressBook, Contact, ContactJson } from '@dave/shared';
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
import type { SortBy, ContactSubtitleField } from '../contexts/Settings';
import { cn } from '../lib/utils';
import ContactDetail, { Avatar } from '../components/ContactDetail';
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

// ── Sort / group helpers ──────────────────────────────────────────────────────

function sortKey(c: Contact, sortBy: SortBy): string {
  const { family, given } = c.data.name;
  if (sortBy === 'last') {
    if (family) return `${family}\x00${given}`.toLowerCase();
  } else {
    if (given) return `${given}\x00${family}`.toLowerCase();
  }
  return c.data.fullName.toLowerCase();
}

function groupLetter(c: Contact, sortBy: SortBy): string {
  const key = sortKey(c, sortBy);
  const ch = key[0] ?? '#';
  return /[a-z]/i.test(ch) ? ch.toUpperCase() : '#';
}

function displayName(c: Contact): string {
  return (
    c.data.fullName ||
    [c.data.name.given, c.data.name.family].filter(Boolean).join(' ') ||
    '(No name)'
  );
}

/** The preferred item of a list, else its first. */
function preferredValue<T extends { value: string; preferred: boolean }>(items: T[]): string {
  return (items.find((i) => i.preferred) ?? items[0])?.value ?? '';
}

function contactField(c: Contact, field: ContactSubtitleField): string {
  switch (field) {
    case 'nickname':
      return c.data.nickname;
    case 'email':
      return preferredValue(c.data.emails);
    case 'phone':
      return preferredValue(c.data.phones);
    case 'organization':
      return c.data.organization;
    case 'title':
      return c.data.title;
    default:
      return '';
  }
}

function matchesSearch(c: Contact, term: string): boolean {
  const t = term.toLowerCase();
  const { data } = c;
  return (
    data.fullName.toLowerCase().includes(t) ||
    data.name.family.toLowerCase().includes(t) ||
    data.name.given.toLowerCase().includes(t) ||
    data.organization.toLowerCase().includes(t) ||
    data.emails.some((e) => e.value.toLowerCase().includes(t)) ||
    data.phones.some((p) => p.value.includes(t)) ||
    data.note.toLowerCase().includes(t)
  );
}

/** The value every contact shares for `field` ('' if none has one), or null when they differ. */
function sharedValue(contacts: Contact[], field: 'organization' | 'title'): string | null {
  const values = new Set(contacts.map((c) => c.data[field]));
  return values.size === 1 ? [...values][0]! : null;
}

// Extra list columns, shown as the list gets wider. The one the subtitle already
// shows is left out.
const LIST_COLUMNS: { field: ContactSubtitleField; className: string }[] = [
  { field: 'email', className: 'hidden @2xl:block w-56' },
  { field: 'phone', className: 'hidden @3xl:block w-40' },
  { field: 'organization', className: 'hidden @4xl:block w-44' },
];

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
  const { contactSort, contactSubtitleField } = useSettings();

  const location = useLocation();
  const navigate = useNavigate();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingSelectId, setPendingSelectId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  // Where a shift-click range starts: the contact last checked or opened.
  const selectionAnchorRef = useRef<string | null>(null);
  const [search, setSearch] = useState('');
  // Mobile-only: collapses the import/export controls. Resets on remount.
  const [actionsOpen, setActionsOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportButtonRef = useRef<HTMLButtonElement>(null);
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

  const allContacts: Contact[] = useMemo(() => {
    const flat = contactQueries.flatMap((q) => q.data ?? []);
    const { sortBy, sortDir } = contactSort;
    flat.sort((a, b) => {
      const cmp = sortKey(a, sortBy).localeCompare(sortKey(b, sortBy));
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return flat;
  }, [contactQueries, contactSort]);

  const filtered = useMemo(() => {
    let result = allContacts.filter((c) => !hiddenAddressBooks.has(c.addressBookId));
    if (search.trim()) result = result.filter((c) => matchesSearch(c, search.trim()));
    return result;
  }, [allContacts, search, hiddenAddressBooks]);

  const groups = useMemo(() => {
    const map = new Map<string, Contact[]>();
    for (const c of filtered) {
      const letter = groupLetter(c, contactSort.sortBy);
      if (!map.has(letter)) map.set(letter, []);
      map.get(letter)!.push(c);
    }
    const entries = [...map.entries()];
    entries.sort(([a], [b]) => {
      if (a === '#') return 1;
      if (b === '#') return -1;
      const cmp = a.localeCompare(b);
      return contactSort.sortDir === 'asc' ? cmp : -cmp;
    });
    return entries;
  }, [filtered, contactSort]);

  // The list in the order it's shown ('#' last), for shift-click ranges.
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

  const addressBooks = useMemo(() => abQuery.data ?? [], [abQuery.data]);
  const addressBookById = useMemo(
    () => new Map(addressBooks.map((ab) => [ab.id, ab])),
    [addressBooks],
  );
  const visibleAddressBooks = addressBooks.filter((ab) => !hiddenAddressBooks.has(ab.id));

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
        contacts.map((contact) => {
          const newData = applyBulkEdit(contact.data, config);
          return updateContact(contact.addressBookId, contact.id, newData, contact.etag).then(
            (result) => ({ result, contact }),
          );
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
      showToast(`Updated ${ok} contact${ok !== 1 ? 's' : ''}${bulkFailureNote(results)}`);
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
    const abId = defaultAbId();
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

  // Esc steps back one level: selection → cleared, edit → detail, detail → closed.
  // An open dialog handles its own Esc.
  useHotkey(
    'Escape',
    () => {
      if (dialogOpen) return;
      if (isMultiSelect) clearSelection();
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
            />
          </div>
        </>
      )}

      {panel.mode === 'edit' && (
        <>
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
          <ToolbarFilterToggle
            open={actionsOpen}
            onToggle={() => setActionsOpen((o) => !o)}
            noun="actions"
            icon={MoreHorizontal}
          />
        </ToolbarPrimaryEnd>

        <ToolbarFilterGroup open={actionsOpen}>
          <div className="flex items-center gap-2 md:ml-auto">
            <button
              onClick={() => importFileRef.current?.click()}
              disabled={importMutation.isPending || addressBooks.length === 0}
              className="flex items-center gap-1.5 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" /> Import
            </button>
            <div className="relative">
              <button
                ref={exportButtonRef}
                onClick={() =>
                  visibleAddressBooks.length === 1
                    ? handleExport(visibleAddressBooks[0]!)
                    : setExportMenuOpen((o) => !o)
                }
                disabled={visibleAddressBooks.length === 0}
                className="flex items-center gap-1.5 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" /> Export
                {visibleAddressBooks.length > 1 && <ChevronDown className="h-3.5 w-3.5" />}
              </button>
              {exportMenuOpen && (
                <AddressBookMenu
                  anchorRef={exportButtonRef}
                  title="Export address book"
                  addressBooks={visibleAddressBooks}
                  onPick={(ab) => handleExport(ab)}
                  onClose={() => setExportMenuOpen(false)}
                />
              )}
            </div>
            <input
              ref={importFileRef}
              type="file"
              accept=".vcf,text/vcard"
              className="hidden"
              onChange={handleImportFile}
            />
          </div>
        </ToolbarFilterGroup>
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
              <div className="px-3 py-1.5 text-xs text-muted-foreground border-b border-border shrink-0">
                {filtered.length} {filtered.length === 1 ? 'contact' : 'contacts'}
              </div>
            ))}

          <div className="flex-1 overflow-y-auto">
            {isLoadingContacts && <LoadingSkeleton />}

            {!isLoadingContacts && filtered.length === 0 && (
              <div className="flex flex-col items-center justify-center h-full gap-2 text-muted-foreground px-4 text-center">
                <UserRound className="h-8 w-8 opacity-40" />
                <p className="text-sm">
                  {search ? 'No matching contacts.' : 'No contacts yet. Create your first one.'}
                </p>
              </div>
            )}

            {groups.map(([letter, contacts]) => (
              <div key={letter}>
                <div className="sticky top-0 z-10 px-3 py-1 text-xs font-semibold text-muted-foreground bg-background/90 backdrop-blur-sm border-b border-border/50">
                  {letter}
                </div>
                {contacts.map((c) => (
                  <ContactListItem
                    key={c.id}
                    contact={c}
                    selected={c.id === selectedId && showDetailPanel}
                    isChecked={selectedIds.has(c.id)}
                    isMultiSelect={isMultiSelect}
                    subtitleField={contactSubtitleField}
                    addressBooks={addressBooks}
                    addressBookColor={addressBookById.get(c.addressBookId)?.color ?? null}
                    onOpen={() => handleSelectContact(c)}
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
  subtitleField,
  addressBooks,
  addressBookColor,
  onOpen,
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
  subtitleField: ContactSubtitleField;
  addressBooks: AddressBook[];
  addressBookColor: string | null;
  onOpen: () => void;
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
  const columns = LIST_COLUMNS.filter((col) => col.field !== subtitleField);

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

      <div className="min-w-0 flex-1">
        <p
          className={cn(
            'text-sm font-medium truncate',
            selected && !isChecked ? 'text-primary' : 'text-foreground',
          )}
        >
          {displayName(contact)}
        </p>
        {subtitle && <p className="text-xs text-muted-foreground truncate">{subtitle}</p>}
      </div>

      {columns.map((col) => (
        <p
          key={col.field}
          className={cn('shrink-0 truncate text-xs text-muted-foreground', col.className)}
        >
          {contactField(contact, col.field)}
        </p>
      ))}

      {/* Per-row actions — shown on hover, as on note cards */}
      {!isMultiSelect && (
        <div
          className={cn(
            'relative shrink-0 transition-opacity',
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
 * A menu under its trigger, portalled and fixed (floating.ts) so the list's sticky
 * letter headers and later rows can't paint over it. A press outside or Esc closes
 * it; its clicks don't reach the row behind it.
 */
function PopoverMenu({
  anchorRef,
  onClose,
  children,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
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
        'fixed left-0 top-0 w-48 rounded-md border border-border bg-background shadow-lg py-1 text-sm',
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
}) {
  const [moveOpen, setMoveOpen] = useState(false);
  const moveButtonRef = useRef<HTMLButtonElement>(null);
  const busy = moving || deleting || editing || merging;
  const abById = new Map(addressBooks.map((ab) => [ab.id, ab]));
  const { contactSubtitleField } = useSettings();
  const bookIds = new Set(contacts.map((c) => c.addressBookId));
  const sharedBook = bookIds.size === 1 ? abById.get([...bookIds][0]!) : undefined;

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
