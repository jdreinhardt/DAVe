/* eslint-disable @eslint-react/no-array-index-key -- read-only render of a contact: rows are never
   reordered here, have no id, and may legitimately repeat, so position is the stable key. */
import { useEffect, useRef, useState } from 'react';
import {
  Mail,
  MessageSquare,
  Phone,
  MapPin,
  Globe,
  Cake,
  StickyNote,
  Tag,
  User,
  Download,
  Edit2,
  Trash2,
  X,
  Copy,
  Check,
} from 'lucide-react';
import type { Contact, VCardAddress } from '@dave/shared';
import { useSettings } from '../contexts/Settings';
import type { MapService } from '../contexts/Settings';
import { cn, buildMapUrl, copyText, phoneHref } from '../lib/utils';
import { useDateFormat } from '../hooks/useDateFormat';
import { describeOtherField } from '../lib/otherFields';
import { todayInZone } from '../lib/timeZone';
import { Link } from 'react-router-dom';
import {
  anniversaryNote,
  birthdayNote,
  formatBirthday,
  nextYearly,
  nextYearlyDate,
} from '../lib/contactList';

interface ContactDetailProps {
  contact: Contact;
  addressBook?: { displayName: string; color: string | null } | null;
  onEdit: () => void;
  onDelete: () => void;
  onExport: () => void;
  onClose: () => void;
  /** Filters the list to a tag; without it the tags aren't buttons. */
  onTagClick?: (tag: string) => void;
}

export default function ContactDetail({
  contact,
  addressBook,
  onEdit,
  onDelete,
  onExport,
  onClose,
  onTagClick,
}: ContactDetailProps) {
  const { data } = contact;
  const { mapService } = useSettings();
  const fmt = useDateFormat();
  const today = todayInZone(fmt.timeZone);

  const displayName =
    data.fullName ||
    [data.name.prefix, data.name.given, data.name.middle, data.name.family, data.name.suffix]
      .filter(Boolean)
      .join(' ') ||
    '(No name)';

  const role = [data.title, data.organization].filter(Boolean).join(' · ');

  return (
    <div className="flex flex-col h-full min-h-0">
      <AccentBar color={addressBook?.color ?? null} />
      {/* Header — title and actions, as in the other views' detail panels */}
      <div className="px-4 pt-3 pb-3 shrink-0 border-b border-border">
        <div className="flex items-center gap-3">
          <Avatar contact={contact} size="md" addressBookColor={addressBook?.color ?? null} />
          <h2 className="text-xl font-semibold text-foreground leading-tight flex-1 min-w-0 truncate">
            {displayName}
          </h2>
          <HeaderButton label="Export" onClick={onExport}>
            <Download className="h-4 w-4" />
          </HeaderButton>
          <HeaderButton label="Edit" onClick={onEdit}>
            <Edit2 className="h-4 w-4" />
          </HeaderButton>
          <HeaderButton label="Delete" onClick={onDelete} destructive>
            <Trash2 className="h-4 w-4" />
          </HeaderButton>
          <HeaderButton label="Close" onClick={onClose}>
            <X className="h-4 w-4" />
          </HeaderButton>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {addressBook && (
            <span className="flex items-center gap-1.5">
              <span
                className="h-2 w-2 rounded-full shrink-0"
                style={{ backgroundColor: addressBook.color || '#6C757D' }}
              />
              {addressBook.displayName}
            </span>
          )}
          {role && <span>{role}</span>}
          {data.nickname && <span className="italic">&ldquo;{data.nickname}&rdquo;</span>}
        </div>
        {data.categories.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {data.categories.map((tag) =>
              onTagClick ? (
                <button
                  key={tag}
                  type="button"
                  onClick={() => onTagClick(tag)}
                  title={`Show contacts tagged ${tag}`}
                  className="px-1.5 py-0.5 rounded text-xs bg-muted text-muted-foreground hover:bg-primary/10 hover:text-primary transition-colors"
                >
                  {tag}
                </button>
              ) : (
                <span
                  key={tag}
                  className="px-1.5 py-0.5 rounded text-xs bg-muted text-muted-foreground"
                >
                  {tag}
                </span>
              ),
            )}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto">
      <div className="p-6 max-w-2xl space-y-6">

      {/* Phones */}
      {data.phones.length > 0 && (
        <Section icon={<Phone className="h-4 w-4" />} title="Phone">
          {data.phones.map((p, i) => (
            <FieldRow
              key={i}
              label={typeLabel(p.types, 'Phone')}
              preferred={p.preferred}
              copy={{ value: p.value, label: 'phone number' }}
            >
              {/* A fax can't take a call or a message; it's there to copy. */}
              {p.types.includes('FAX') ? (
                <span className="text-sm text-foreground">{p.value}</span>
              ) : (
                <PhoneMenu value={p.value} />
              )}
            </FieldRow>
          ))}
        </Section>
      )}

      {/* Emails */}
      {data.emails.length > 0 && (
        <Section icon={<Mail className="h-4 w-4" />} title="Email">
          {data.emails.map((e, i) => (
            <FieldRow
              key={i}
              label={typeLabel(e.types, 'Email')}
              preferred={e.preferred}
              copy={{ value: e.value, label: 'email address' }}
            >
              <a
                href={`mailto:${e.value}`}
                className="text-primary hover:underline break-all"
              >
                {e.value}
              </a>
            </FieldRow>
          ))}
        </Section>
      )}

      {/* Addresses */}
      {data.addresses.length > 0 && (
        <Section icon={<MapPin className="h-4 w-4" />} title="Address">
          {data.addresses.map((a, i) => (
            <FieldRow
              key={i}
              label={typeLabel(a.types, 'Address')}
              preferred={a.preferred}
              copy={{ value: addressLines(a).join('\n'), label: 'address' }}
            >
              <AddressBlock address={a} mapService={mapService} />
            </FieldRow>
          ))}
        </Section>
      )}

      {/* URLs */}
      {data.urls.length > 0 && (
        <Section icon={<Globe className="h-4 w-4" />} title="Website">
          {data.urls.map((url, i) => (
            <FieldRow key={i} copy={{ value: url, label: 'website' }}>
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline break-all"
              >
                {url}
              </a>
            </FieldRow>
          ))}
        </Section>
      )}

      {/* Personal dates */}
      {(data.birthday || data.anniversary) && (
        <Section icon={<Cake className="h-4 w-4" />} title="Important dates">
          {data.birthday && (
            <FieldRow label="Birthday">
              <YearlyDate
                value={data.birthday}
                note={birthdayNote(data.birthday, today)}
                today={today}
                locale={fmt.locale}
              />
            </FieldRow>
          )}
          {data.anniversary && (
            <FieldRow label="Anniversary">
              <YearlyDate
                value={data.anniversary}
                note={anniversaryNote(data.anniversary, today)}
                today={today}
                locale={fmt.locale}
              />
            </FieldRow>
          )}
        </Section>
      )}

      {/* Note */}
      {data.note && (
        <Section icon={<StickyNote className="h-4 w-4" />} title="Note">
          <p className="text-sm text-foreground whitespace-pre-wrap">{data.note}</p>
        </Section>
      )}

      {/* Other fields: standard ones without a section of their own, and X- ones */}
      {data.customFields.length > 0 && (
        <Section icon={<Tag className="h-4 w-4" />} title="Other fields">
          {data.customFields.map((f, i) => {
            const shown = describeOtherField(f, fmt.locale);
            return (
              <FieldRow key={i} label={shown.label}>
                {shown.href ? (
                  <a
                    href={shown.href}
                    {...(/^https?:/i.test(shown.href)
                      ? { target: '_blank', rel: 'noopener noreferrer' }
                      : {})}
                    className="text-sm text-primary hover:underline break-all"
                  >
                    {shown.value}
                  </a>
                ) : (
                  <span className="text-sm text-foreground break-all">{shown.value}</span>
                )}
              </FieldRow>
            );
          })}
        </Section>
      )}

      {/* Footer meta */}
      <p className="text-xs text-muted-foreground/60 pt-2 border-t border-border">
        vCard {data.version}
      </p>
      </div>
      </div>
    </div>
  );
}

/** The address book's colour across the top of a contact pane, as on task details. */
export function AccentBar({ color }: { color: string | null }) {
  return (
    <div className="h-1.5 w-full shrink-0" style={{ backgroundColor: color || '#6C757D' }} />
  );
}

function HeaderButton({
  label,
  onClick,
  destructive = false,
  children,
}: {
  label: string;
  onClick: () => void;
  destructive?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={cn(
        'shrink-0 p-1.5 rounded-md transition-colors',
        destructive
          ? 'text-destructive/60 hover:text-destructive hover:bg-destructive/10'
          : 'text-muted-foreground hover:text-foreground hover:bg-muted',
      )}
    >
      {children}
    </button>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────────

function Section({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        {icon}
        <span className="text-xs font-semibold uppercase tracking-wider">{title}</span>
      </div>
      <div className="pl-5 space-y-2">{children}</div>
    </div>
  );
}

function FieldRow({
  label,
  preferred,
  copy,
  children,
}: {
  label?: string;
  preferred?: boolean;
  /** Adds a copy button after the value; `label` names it ("Copy email address"). */
  copy?: { value: string; label: string };
  children: React.ReactNode;
}) {
  return (
    <div className="group flex items-start gap-3">
      {/* A fixed column, so the values line up whatever their labels say. A row
          without a label takes the full width: an empty column reads as a gap. */}
      {label !== undefined && (
        <div className="w-24 shrink-0 mt-0.5">
          <span
            title={label}
            className={cn(
              'inline-block max-w-full truncate align-top text-xs rounded px-1.5 py-0.5',
              preferred
                ? 'bg-primary/10 text-primary font-medium'
                : 'bg-muted text-muted-foreground',
            )}
          >
            {label}
          </span>
        </div>
      )}
      <div className="flex-1 min-w-0 flex items-start gap-1 text-sm">
        <div className="min-w-0">{children}</div>
        {copy && <CopyButton value={copy.value} label={copy.label} />}
      </div>
    </div>
  );
}

/**
 * Copies a value, then shows a tick for a moment. Shown on hover or focus where
 * there's a mouse; always on touch screens, which have no hover.
 */
function CopyButton({ value, label }: { value: string; label: string }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => {
    if (!result) return;
    const t = setTimeout(() => setResult(null), 1500);
    return () => clearTimeout(t);
  }, [result]);
  const title =
    result === 'copied' ? 'Copied' : result === 'failed' ? "Couldn't copy" : `Copy ${label}`;
  return (
    <>
      <button
        type="button"
        onClick={() => void copyText(value).then((ok) => setResult(ok ? 'copied' : 'failed'))}
        title={title}
        aria-label={`Copy ${label}`}
        className={cn(
          'shrink-0 -my-0.5 p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-opacity',
          result
            ? 'opacity-100'
            : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100',
        )}
      >
        {result === 'copied' ? (
          <Check className="h-3.5 w-3.5 text-green-600 dark:text-green-400" />
        ) : result === 'failed' ? (
          <X className="h-3.5 w-3.5 text-destructive" />
        ) : (
          <Copy className="h-3.5 w-3.5" />
        )}
      </button>
      <span className="sr-only" aria-live="polite">
        {result === 'copied' ? 'Copied' : result === 'failed' ? "Couldn't copy" : ''}
      </span>
    </>
  );
}

/** A phone number that opens Call and Message, as a small menu. */
function PhoneMenu({ value }: { value: string }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Capture, and stopped here: Esc closes this menu, not the contact behind it.
      e.stopPropagation();
      e.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? i + 1 : i - 1;
    items[(next + items.length) % items.length]?.focus();
  };

  const item =
    'flex items-center gap-2 px-3 py-1.5 text-sm text-foreground hover:bg-muted focus:bg-muted focus:outline-none';
  return (
    <div className="relative inline-block">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="text-sm text-primary hover:underline text-left"
      >
        {value}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div
            ref={menuRef}
            role="menu"
            aria-label={value}
            onKeyDown={onMenuKey}
            className="absolute left-0 top-full mt-1 z-20 w-36 rounded-md border border-border bg-background shadow-lg py-1"
          >
            <a
              role="menuitem"
              href={phoneHref('tel', value)}
              className={item}
              onClick={() => setOpen(false)}
            >
              <Phone className="h-4 w-4 text-muted-foreground" />
              Call
            </a>
            <a
              role="menuitem"
              href={phoneHref('sms', value)}
              className={item}
              onClick={() => setOpen(false)}
            >
              <MessageSquare className="h-4 w-4 text-muted-foreground" />
              Message
            </a>
          </div>
        </>
      )}
    </div>
  );
}

/** A birthday or anniversary, with how long until it next comes round. */
function YearlyDate({
  value,
  note,
  today,
  locale,
}: {
  value: string;
  note: string | null;
  today: string;
  locale: string;
}) {
  const isToday = nextYearly(value, today)?.daysUntil === 0;
  const label = formatBirthday(value, locale, 'long');
  // The next one (today, on the day), as the note beside it counts to.
  const next = nextYearlyDate(value, today);
  return (
    <>
      {next ? (
        // Opened in the Calendar's day view.
        <Link
          to="/calendar"
          state={{ date: next }}
          title="Show the next one in the calendar"
          className="text-primary hover:underline"
        >
          {label}
        </Link>
      ) : (
        <span className="text-foreground">{label}</span>
      )}
      {note && (
        <span
          className={cn(
            'block text-xs',
            isToday ? 'text-primary font-medium' : 'text-muted-foreground',
          )}
        >
          {note}
        </span>
      )}
    </>
  );
}

function addressLines(address: VCardAddress): string[] {
  return [
    address.street,
    [address.city, address.region, address.postalCode].filter(Boolean).join(', '),
    address.country,
  ].filter(Boolean);
}

function AddressBlock({ address, mapService }: { address: VCardAddress; mapService: MapService }) {
  const lines = addressLines(address);
  const query = lines.join(', ');
  return (
    <a
      href={buildMapUrl(query, mapService)}
      target="_blank"
      rel="noopener noreferrer"
      className="hover:underline text-primary"
    >
      <address className="not-italic text-sm leading-relaxed">
        {lines.map((l, i) => (
          <span key={i}>
            {l}
            {i < lines.length - 1 && <br />}
          </span>
        ))}
      </address>
    </a>
  );
}

// ── Exported avatar (reused in list) ─────────────────────────────────────────

export function Avatar({
  contact,
  size = 'md',
  addressBookColor,
}: {
  contact: Contact;
  size?: 'sm' | 'md' | 'lg';
  addressBookColor?: string | null;
}) {
  const { data } = contact;
  const sizeClass = { sm: 'h-8 w-8 text-xs', md: 'h-10 w-10 text-sm', lg: 'h-16 w-16 text-xl' }[
    size
  ];

  if (data.photo) {
    return (
      <img
        src={data.photo}
        alt=""
        className={cn('rounded-full object-cover shrink-0 bg-muted', sizeClass)}
      />
    );
  }

  const initials = getInitials(data.name.given, data.name.family, data.fullName);
  const hasColor = addressBookColor != null;

  return (
    <div
      className={cn(
        'rounded-full shrink-0 flex items-center justify-center font-semibold select-none',
        hasColor ? '' : 'bg-primary/10 text-primary',
        sizeClass,
      )}
      style={hasColor ? { backgroundColor: addressBookColor + '33', color: addressBookColor } : undefined}
    >
      {initials || <User className="h-1/2 w-1/2" />}
    </div>
  );
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function getInitials(given: string, family: string, fullName: string): string {
  if (given || family) {
    return [(given[0] ?? ''), (family[0] ?? '')].join('').toUpperCase();
  }
  const words = fullName.trim().split(/\s+/);
  if (words.length >= 2) return (words[0]![0]! + words[words.length - 1]![0]!).toUpperCase();
  return (fullName[0] ?? '').toUpperCase();
}

function typeLabel(types: string[], fallback: string): string {
  if (types.length === 0) return fallback;
  // Map common uppercase type codes to friendly labels
  const friendly: Record<string, string> = {
    HOME: 'Home', WORK: 'Work', CELL: 'Mobile', MOBILE: 'Mobile',
    VOICE: 'Voice', FAX: 'Fax', OTHER: 'Other',
  };
  return types.map((t) => friendly[t] ?? t).join(' / ');
}

// Re-export helpers used by the list
export { getInitials };
