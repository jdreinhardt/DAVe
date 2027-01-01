/* eslint-disable @eslint-react/no-array-index-key -- read-only render of a contact: rows are never
   reordered here, have no id, and may legitimately repeat, so position is the stable key. */
import { useState } from 'react';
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
} from 'lucide-react';
import type { Contact, VCardAddress } from '@dave/shared';
import { useSettings } from '../contexts/Settings';
import type { MapService } from '../contexts/Settings';
import { cn, buildMapUrl, parseFloatingDate } from '../lib/utils';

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
  const [openPhonePopup, setOpenPhonePopup] = useState<number | null>(null);

  const displayName =
    data.fullName ||
    [data.name.prefix, data.name.given, data.name.middle, data.name.family, data.name.suffix]
      .filter(Boolean)
      .join(' ') ||
    '(No name)';

  const role = [data.title, data.organization].filter(Boolean).join(' · ');

  return (
    <div className="flex flex-col h-full min-h-0">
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
          {data.phones.map((p, i) => {
            const isMobile = p.types.some((t) => t === 'CELL' || t === 'MOBILE');
            return (
              <FieldRow key={i} label={typeLabel(p.types, 'Phone')} preferred={p.preferred}>
                {isMobile ? (
                  <div className="relative inline-block">
                    <button
                      onClick={() => setOpenPhonePopup(openPhonePopup === i ? null : i)}
                      className="text-sm text-primary hover:underline"
                    >
                      {p.value}
                    </button>
                    {openPhonePopup === i && (
                      <>
                        <div className="fixed inset-0 z-10" onClick={() => setOpenPhonePopup(null)} />
                        <div className="absolute left-0 top-full mt-1 z-20 w-36 rounded-md border border-border bg-background shadow-lg py-1">
                          <a
                            href={`tel:${p.value}`}
                            className="flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted"
                            onClick={() => setOpenPhonePopup(null)}
                          >
                            <Phone className="h-4 w-4 text-muted-foreground" />
                            Call
                          </a>
                          <a
                            href={`sms:${p.value}`}
                            className="flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted"
                            onClick={() => setOpenPhonePopup(null)}
                          >
                            <MessageSquare className="h-4 w-4 text-muted-foreground" />
                            Message
                          </a>
                        </div>
                      </>
                    )}
                  </div>
                ) : (
                  <a href={`tel:${p.value}`} className="text-sm text-primary hover:underline">
                    {p.value}
                  </a>
                )}
              </FieldRow>
            );
          })}
        </Section>
      )}

      {/* Emails */}
      {data.emails.length > 0 && (
        <Section icon={<Mail className="h-4 w-4" />} title="Email">
          {data.emails.map((e, i) => (
            <FieldRow key={i} label={typeLabel(e.types, 'Email')} preferred={e.preferred}>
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
            <FieldRow key={i} label={typeLabel(a.types, 'Address')} preferred={a.preferred}>
              <AddressBlock address={a} mapService={mapService} />
            </FieldRow>
          ))}
        </Section>
      )}

      {/* URLs */}
      {data.urls.length > 0 && (
        <Section icon={<Globe className="h-4 w-4" />} title="Website">
          {data.urls.map((url, i) => (
            <FieldRow key={i}>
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
          {data.birthday && <FieldRow label="Birthday">{formatDate(data.birthday)}</FieldRow>}
          {data.anniversary && (
            <FieldRow label="Anniversary">{formatDate(data.anniversary)}</FieldRow>
          )}
        </Section>
      )}

      {/* Note */}
      {data.note && (
        <Section icon={<StickyNote className="h-4 w-4" />} title="Note">
          <p className="text-sm text-foreground whitespace-pre-wrap">{data.note}</p>
        </Section>
      )}

      {/* Custom fields */}
      {data.customFields.length > 0 && (
        <Section icon={<Tag className="h-4 w-4" />} title="Custom fields">
          {data.customFields.map((f, i) => (
            <FieldRow key={i} label={f.property}>
              <span className="text-sm text-foreground break-all">{f.value}</span>
            </FieldRow>
          ))}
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
  children,
}: {
  label?: string;
  preferred?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3">
      {label !== undefined && (
        <span
          className={cn(
            'text-xs rounded px-1.5 py-0.5 shrink-0 mt-0.5',
            preferred
              ? 'bg-primary/10 text-primary font-medium'
              : 'bg-muted text-muted-foreground',
          )}
        >
          {label}
        </span>
      )}
      <div className="flex-1 text-sm">{children}</div>
    </div>
  );
}

function AddressBlock({ address, mapService }: { address: VCardAddress; mapService: MapService }) {
  const lines = [
    address.street,
    [address.city, address.region, address.postalCode].filter(Boolean).join(', '),
    address.country,
  ].filter(Boolean);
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

function formatDate(iso: string): string {
  // Birthdays are floating dates — parseFloatingDate keeps them off UTC so they
  // don't render a day early. No-year values (--MMDD) format without the year.
  const parsed = parseFloatingDate(iso);
  if (!parsed) return iso;
  return parsed.date.toLocaleDateString(
    undefined,
    parsed.hasYear
      ? { year: 'numeric', month: 'long', day: 'numeric' }
      : { month: 'long', day: 'numeric' },
  );
}

// Re-export helpers used by the list
export { getInitials };
