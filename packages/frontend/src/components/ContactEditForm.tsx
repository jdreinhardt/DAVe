import { useState, useRef } from 'react';
import { Plus, Trash2, Camera, X, UserRound } from 'lucide-react';
import type {
  AddressBook,
  ContactJson,
  VCardAddress,
  VCardCustomField,
  VCardEmail,
  VCardPhone,
} from '@dave/shared';
import { cn } from '../lib/utils';
import PhotoCropModal from './PhotoCropModal';
import { DateInput } from './DatePicker';
import TagInput from './TagInput';
import { TimeZonePicker } from './TimeZonePicker';
import { displayZone, isValidZone } from '../lib/timeZone';
import {
  EXPERTISE_LEVELS,
  GENDER_SEXES,
  IMPP_SCHEMES,
  OTHER_FIELDS,
  RELATED_TYPES,
  SOCIAL_SERVICES,
  escapeText,
  fieldKind,
  formatGender,
  formatImpp,
  isBlankOtherField,
  isTextValue,
  newOtherField,
  param,
  parseGender,
  parseImpp,
  unescapeText,
  withParam,
  type OtherFieldKind,
} from '../lib/otherFields';

// ── Types ─────────────────────────────────────────────────────────────────────

interface ContactEditFormProps {
  initial: ContactJson;
  addressBooks: AddressBook[];
  selectedAddressBookId: string;
  onAddressBookChange: (id: string) => void;
  onSave: (data: ContactJson) => void;
  onCancel: () => void;
  saving: boolean;
  /** Tags already in use, offered as the user types. */
  tagSuggestions?: string[];
}

// ── Defaults ──────────────────────────────────────────────────────────────────

export function emptyContactJson(): ContactJson {
  return {
    uid: '',
    version: '3.0',
    name: { prefix: '', given: '', middle: '', family: '', suffix: '' },
    fullName: '',
    nickname: '',
    organization: '',
    title: '',
    phones: [],
    emails: [],
    addresses: [],
    urls: [],
    birthday: null,
    anniversary: null,
    note: '',
    photo: null,
    customFields: [],
    categories: [],
  };
}

const PHONE_TYPES = ['CELL', 'HOME', 'WORK', 'VOICE', 'FAX', 'OTHER'];
const EMAIL_TYPES = ['HOME', 'WORK', 'OTHER'];
const ADDRESS_TYPES = ['HOME', 'WORK', 'OTHER'];

// ── Main component ────────────────────────────────────────────────────────────

export default function ContactEditForm({
  initial,
  addressBooks,
  selectedAddressBookId,
  onAddressBookChange,
  onSave,
  onCancel,
  saving,
  tagSuggestions,
}: ContactEditFormProps) {
  const [data, setData] = useState<ContactJson>(() => ({ ...initial }));
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // True when the user has manually typed in the Display name field, meaning we
  // should stop overwriting it when given/family name fields change.
  // Also true on load if the stored fullName doesn't match the auto-derived value
  // (e.g. includes a prefix, or was set to something entirely different).
  const [fullNameCustomized, setFullNameCustomized] = useState(
    () =>
      !!initial.fullName &&
      initial.fullName !== [initial.name.given, initial.name.family].filter(Boolean).join(' '),
  );

  const set = <K extends keyof ContactJson>(key: K, value: ContactJson[K]) =>
    setData((d) => ({ ...d, [key]: value }));

  // ── Phones ────────────────────────────────────────────────────────────────

  const addPhone = () =>
    set('phones', [...data.phones, { value: '', types: ['CELL'], preferred: false }]);

  const updatePhone = (i: number, patch: Partial<VCardPhone>) =>
    set('phones', data.phones.map((p, idx) => (idx === i ? { ...p, ...patch } : p)));

  const removePhone = (i: number) =>
    set('phones', data.phones.filter((_, idx) => idx !== i));

  // ── Emails ────────────────────────────────────────────────────────────────

  const addEmail = () =>
    set('emails', [...data.emails, { value: '', types: ['HOME'], preferred: false }]);

  const updateEmail = (i: number, patch: Partial<VCardEmail>) =>
    set('emails', data.emails.map((e, idx) => (idx === i ? { ...e, ...patch } : e)));

  const removeEmail = (i: number) =>
    set('emails', data.emails.filter((_, idx) => idx !== i));

  // ── Addresses ─────────────────────────────────────────────────────────────

  const addAddress = () =>
    set('addresses', [
      ...data.addresses,
      { types: ['HOME'], street: '', city: '', region: '', postalCode: '', country: '', preferred: false },
    ]);

  const updateAddress = (i: number, patch: Partial<VCardAddress>) =>
    set('addresses', data.addresses.map((a, idx) => (idx === i ? { ...a, ...patch } : a)));

  const removeAddress = (i: number) =>
    set('addresses', data.addresses.filter((_, idx) => idx !== i));

  // ── URLs ──────────────────────────────────────────────────────────────────

  const addUrl = () => set('urls', [...data.urls, '']);
  const updateUrl = (i: number, v: string) =>
    set('urls', data.urls.map((u, idx) => (idx === i ? v : u)));
  const removeUrl = (i: number) =>
    set('urls', data.urls.filter((_, idx) => idx !== i));

  // ── Other fields ──────────────────────────────────────────────────────────

  // Each row's editor is fixed when the row appears, not re-derived from its
  // property: typing "LANGUAGE" into a custom row mustn't turn it into a
  // Language row at "LANG".
  const [fieldKinds, setFieldKinds] = useState<OtherFieldKind[]>(() =>
    initial.customFields.map((f) => fieldKind(f.property)));
  const hasGender = data.customFields.some((f) => fieldKind(f.property) === 'gender');

  const addOtherField = (kind: OtherFieldKind) => {
    set('customFields', [...data.customFields, newOtherField(kind, data.version, displayZone())]);
    setFieldKinds((k) => [...k, kind]);
  };

  const updateCustomField = (i: number, patch: Partial<VCardCustomField>) =>
    set('customFields', data.customFields.map((f, idx) => (idx === i ? { ...f, ...patch } : f)));

  const removeCustomField = (i: number) => {
    set('customFields', data.customFields.filter((_, idx) => idx !== i));
    setFieldKinds((k) => k.filter((_, idx) => idx !== i));
  };

  // ── Photo ─────────────────────────────────────────────────────────────────

  const handlePhotoFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Reset input so the same file can be re-selected after crop cancel
    e.target.value = '';
    const reader = new FileReader();
    reader.onload = () => setCropSrc(reader.result as string);
    reader.readAsDataURL(file);
  };

  // ── Submit ────────────────────────────────────────────────────────────────

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // Auto-compute FN from name parts if blank
    const fullName = data.fullName.trim() ||
      [data.name.prefix, data.name.given, data.name.middle, data.name.family, data.name.suffix]
        .filter(Boolean).join(' ');
    // A field added here and left empty is dropped; a stored one is kept as it is.
    const customFields = data.customFields.filter((f) => f.key || !isBlankOtherField(f));
    onSave({ ...data, fullName, customFields });
  };

  return (
    <>
      {cropSrc && (
        <PhotoCropModal
          imageSrc={cropSrc}
          onSave={(uri) => { set('photo', uri); setCropSrc(null); }}
          onCancel={() => setCropSrc(null)}
        />
      )}

      <form onSubmit={handleSubmit} className="flex flex-col h-full">
        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">

          {/* Address book selector (only show when creating) */}
          {addressBooks.length > 1 && (
            <FormSection title="Address book">
              <select
                value={selectedAddressBookId}
                onChange={(e) => onAddressBookChange(e.target.value)}
                className={inputCls}
              >
                {addressBooks.map((ab) => (
                  <option key={ab.id} value={ab.id}>{ab.displayName}</option>
                ))}
              </select>
            </FormSection>
          )}

          {/* Photo */}
          <FormSection title="Photo">
            <div className="flex items-center gap-4">
              {data.photo ? (
                <img
                  src={data.photo}
                  alt=""
                  className="h-20 w-20 rounded-full object-cover border border-border"
                />
              ) : (
                <div className="h-20 w-20 rounded-full bg-muted flex items-center justify-center border border-border">
                  <UserRound className="h-8 w-8 text-muted-foreground" />
                </div>
              )}
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className={cn('flex items-center gap-1.5', outlineBtnCls)}
                >
                  <Camera className="h-3.5 w-3.5" />
                  {data.photo ? 'Change photo' : 'Add photo'}
                </button>
                {data.photo && (
                  <button
                    type="button"
                    onClick={() => set('photo', null)}
                    className="flex items-center gap-1.5 text-sm text-destructive hover:underline"
                  >
                    <X className="h-3.5 w-3.5" /> Remove
                  </button>
                )}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={handlePhotoFileChange}
              />
            </div>
          </FormSection>

          {/* Name */}
          <FormSection title="Name">
            <div className="grid grid-cols-2 gap-2">
              <div className="col-span-2">
                <label className={labelCls}>Display name</label>
                <input
                  type="text"
                  placeholder="Full name (auto-computed if blank)"
                  value={data.fullName}
                  onChange={(e) => {
                    set('fullName', e.target.value);
                    setFullNameCustomized(true);
                  }}
                  className={inputCls}
                />
              </div>
              {([
                ['given', 'First'],
                ['family', 'Last'],
                ['middle', 'Middle'],
                ['prefix', 'Prefix (Dr., Mr., …)'],
                ['suffix', 'Suffix (Jr., III, …)'],
              ] as const).map(([field, placeholder]) => (
                <div key={field}>
                  <label className={labelCls}>{placeholder}</label>
                  <input
                    type="text"
                    placeholder={placeholder}
                    value={data.name[field]}
                    onChange={(e) => {
                      const newName = { ...data.name, [field]: e.target.value };
                      setData((d) => {
                        const next = { ...d, name: newName };
                        if (!fullNameCustomized && (field === 'given' || field === 'family')) {
                          next.fullName = [newName.given, newName.family].filter(Boolean).join(' ');
                        }
                        return next;
                      });
                    }}
                    className={inputCls}
                  />
                </div>
              ))}
              <div>
                <label className={labelCls}>Nickname</label>
                <input
                  type="text"
                  placeholder="Nickname"
                  value={data.nickname}
                  onChange={(e) => set('nickname', e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>
          </FormSection>

          {/* Work */}
          <FormSection title="Work">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={labelCls}>Organization</label>
                <input
                  type="text"
                  placeholder="Company"
                  value={data.organization}
                  onChange={(e) => set('organization', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Title</label>
                <input
                  type="text"
                  placeholder="Job title"
                  value={data.title}
                  onChange={(e) => set('title', e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>
          </FormSection>

          {/* Tags (CATEGORIES) */}
          <FormSection title="Tags">
            <TagInput
              value={data.categories}
              onChange={(v) => set('categories', v)}
              suggestions={tagSuggestions}
            />
          </FormSection>

          {/* Phones */}
          <FormSection
            title="Phone"
            action={<AddRowButton onClick={addPhone} />}
          >
            {data.phones.map((p, i) => (
              // Index key: stateless controlled rows; no id, may repeat.
              // eslint-disable-next-line @eslint-react/no-array-index-key
              <div key={i} className="flex gap-2 items-start">
                <TypeSelect
                  options={PHONE_TYPES}
                  value={p.types[0] ?? 'CELL'}
                  onChange={(t) => updatePhone(i, { types: [t] })}
                />
                <input
                  type="tel"
                  placeholder="Phone number"
                  value={p.value}
                  onChange={(e) => updatePhone(i, { value: e.target.value })}
                  className={cn(inputCls, 'flex-1')}
                />
                <label className="flex items-center gap-1 text-xs text-muted-foreground mt-2 shrink-0 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={p.preferred}
                    onChange={(e) => updatePhone(i, { preferred: e.target.checked })}
                    className="accent-primary"
                  />
                  Pref
                </label>
                <RemoveButton onClick={() => removePhone(i)} />
              </div>
            ))}
          </FormSection>

          {/* Emails */}
          <FormSection
            title="Email"
            action={<AddRowButton onClick={addEmail} />}
          >
            {data.emails.map((e, i) => (
              // Index key: stateless controlled rows; no id, may repeat.
              // eslint-disable-next-line @eslint-react/no-array-index-key
              <div key={i} className="flex gap-2 items-start">
                <TypeSelect
                  options={EMAIL_TYPES}
                  value={e.types[0] ?? 'HOME'}
                  onChange={(t) => updateEmail(i, { types: [t] })}
                />
                <input
                  type="email"
                  placeholder="Email address"
                  value={e.value}
                  onChange={(ev) => updateEmail(i, { value: ev.target.value })}
                  className={cn(inputCls, 'flex-1')}
                />
                <label className="flex items-center gap-1 text-xs text-muted-foreground mt-2 shrink-0 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={e.preferred}
                    onChange={(ev) => updateEmail(i, { preferred: ev.target.checked })}
                    className="accent-primary"
                  />
                  Pref
                </label>
                <RemoveButton onClick={() => removeEmail(i)} />
              </div>
            ))}
          </FormSection>

          {/* Addresses */}
          <FormSection
            title="Address"
            action={<AddRowButton onClick={addAddress} />}
          >
            {data.addresses.map((a, i) => (
              // Index key: stateless controlled rows; no id, may repeat.
              // eslint-disable-next-line @eslint-react/no-array-index-key
              <div key={i} className="space-y-2 border border-border rounded-md p-3">
                <div className="flex gap-2 items-center">
                  <TypeSelect
                    options={ADDRESS_TYPES}
                    value={a.types[0] ?? 'HOME'}
                    onChange={(t) => updateAddress(i, { types: [t] })}
                  />
                  <label className="flex items-center gap-1 text-xs text-muted-foreground cursor-pointer ml-auto">
                    <input
                      type="checkbox"
                      checked={a.preferred}
                      onChange={(e) => updateAddress(i, { preferred: e.target.checked })}
                      className="accent-primary"
                    />
                    Preferred
                  </label>
                  <RemoveButton onClick={() => removeAddress(i)} />
                </div>
                <input
                  type="text"
                  placeholder="Street"
                  value={a.street}
                  onChange={(e) => updateAddress(i, { street: e.target.value })}
                  className={inputCls}
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder="City"
                    value={a.city}
                    onChange={(e) => updateAddress(i, { city: e.target.value })}
                    className={inputCls}
                  />
                  <input
                    type="text"
                    placeholder="State / Region"
                    value={a.region}
                    onChange={(e) => updateAddress(i, { region: e.target.value })}
                    className={inputCls}
                  />
                  <input
                    type="text"
                    placeholder="Postal code"
                    value={a.postalCode}
                    onChange={(e) => updateAddress(i, { postalCode: e.target.value })}
                    className={inputCls}
                  />
                  <input
                    type="text"
                    placeholder="Country"
                    value={a.country}
                    onChange={(e) => updateAddress(i, { country: e.target.value })}
                    className={inputCls}
                  />
                </div>
              </div>
            ))}
          </FormSection>

          {/* URLs */}
          <FormSection
            title="Website"
            action={<AddRowButton onClick={addUrl} />}
          >
            {data.urls.map((url, i) => (
              // Index key: stateless controlled rows; no id, may repeat.
              // eslint-disable-next-line @eslint-react/no-array-index-key
              <div key={i} className="flex gap-2">
                <input
                  type="url"
                  placeholder="https://…"
                  value={url}
                  onChange={(e) => updateUrl(i, e.target.value)}
                  className={cn(inputCls, 'flex-1')}
                />
                <RemoveButton onClick={() => removeUrl(i)} />
              </div>
            ))}
          </FormSection>

          {/* Dates */}
          <FormSection title="Important dates">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={labelCls}>Birthday</label>
                <DateInput
                  aria-label="Birthday"
                  value={data.birthday ?? ''}
                  onChange={(v) => set('birthday', v || null)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Anniversary</label>
                <DateInput
                  aria-label="Anniversary"
                  value={data.anniversary ?? ''}
                  onChange={(v) => set('anniversary', v || null)}
                  className={inputCls}
                />
              </div>
            </div>
          </FormSection>

          {/* Note */}
          <FormSection title="Note">
            <textarea
              rows={3}
              placeholder="Notes…"
              value={data.note}
              onChange={(e) => set('note', e.target.value)}
              className={cn(inputCls, 'resize-y')}
            />
          </FormSection>

          {/* Other fields: standard ones without a section of their own, and custom X- ones */}
          <FormSection
            title="Other fields"
            action={<AddFieldMenu hasGender={hasGender} onAdd={addOtherField} />}
          >
            {data.customFields.map((cf, i) => {
              const kind = fieldKinds[i] ?? fieldKind(cf.property);
              const label = OTHER_FIELDS.find((d) => d.kind === kind)?.label;
              return (
                // Index key: stateless controlled rows; no id, may repeat.
                // eslint-disable-next-line @eslint-react/no-array-index-key
                <div key={i} className="flex gap-2 items-start">
                  {kind === 'custom' ? (
                    <input
                      type="text"
                      aria-label="Property"
                      placeholder="X-PROPERTY"
                      value={cf.property}
                      onChange={(e) => updateCustomField(i, { property: e.target.value.toUpperCase() })}
                      className={cn(inputCls, 'w-28 shrink-0 font-mono text-xs')}
                    />
                  ) : (
                    <span className="w-28 shrink-0 pt-2 text-xs text-muted-foreground">{label}</span>
                  )}
                  <div className="flex flex-1 min-w-0 flex-wrap gap-2">
                    <OtherFieldInputs
                      field={cf}
                      kind={kind}
                      version={data.version}
                      label={label ?? cf.property}
                      onChange={(patch) => updateCustomField(i, patch)}
                    />
                  </div>
                  <RemoveButton onClick={() => removeCustomField(i)} />
                </div>
              );
            })}
          </FormSection>
        </div>

        {/* Footer */}
        <div className="border-t border-border px-6 py-3 flex gap-2 justify-end bg-background">
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className={cn(outlineBtnCls, 'px-4')}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-md bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────────

function FormSection({
  title,
  children,
  action,
}: {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {title}
        </span>
        {action}
      </div>
      <div className="space-y-2">{children}</div>
    </div>
  );
}

function TypeSelect({
  options,
  value,
  onChange,
}: {
  options: string[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        'rounded-md border border-input bg-background px-2 py-1.5 text-xs text-foreground',
        'focus:outline-none focus:ring-2 focus:ring-ring shrink-0',
      )}
    >
      {options.map((o) => (
        <option key={o} value={o}>
          {capitalize(o)}
        </option>
      ))}
    </select>
  );
}

function AddRowButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-1 text-xs text-primary hover:underline"
    >
      <Plus className="h-3 w-3" /> Add
    </button>
  );
}

/**
 * "+ Add" for other fields: it looks like the other sections' Add, but opens a
 * list of fields to pick from (a native select under the label, so it works the
 * same with a keyboard and on phones).
 */
function AddFieldMenu({
  hasGender,
  onAdd,
}: {
  hasGender: boolean;
  onAdd: (kind: OtherFieldKind) => void;
}) {
  return (
    <label className="relative flex items-center gap-1 rounded text-xs text-primary hover:underline has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
      <Plus className="h-3 w-3" /> Add
      <select
        aria-label="Add a field"
        value=""
        onChange={(e) => { if (e.target.value) onAdd(e.target.value as OtherFieldKind); }}
        className="absolute inset-0 w-full cursor-pointer opacity-0"
      >
        <option value="" disabled>Add a field</option>
        {/* GENDER may appear once on a card */}
        {OTHER_FIELDS.filter((d) => !(d.single && hasGender)).map((d) => (
          <option key={d.kind} value={d.kind}>{d.label}</option>
        ))}
        <option value="custom">Custom field…</option>
      </select>
    </label>
  );
}

/**
 * The inputs for one other field. Text values are shown unescaped and written
 * escaped (RFC 6350 §3.4); a field is only rewritten when it's edited, so one
 * left alone goes back exactly as stored.
 */
function OtherFieldInputs({
  field,
  kind,
  version,
  label,
  onChange,
}: {
  field: VCardCustomField;
  kind: OtherFieldKind;
  version: string;
  label: string;
  onChange: (patch: Partial<VCardCustomField>) => void;
}) {
  const { value, parameters } = field;
  const setParam = (name: string, v: string) => onChange({ parameters: withParam(parameters, name, v) });
  const textInput = (placeholder: string) => (
    <input
      type="text"
      aria-label={label}
      placeholder={placeholder}
      value={unescapeText(value)}
      onChange={(e) => onChange({ value: escapeText(e.target.value) })}
      className={fieldInputCls}
    />
  );
  const rawInput = (placeholder: string, type = 'text') => (
    <input
      type={type}
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange({ value: e.target.value })}
      className={fieldInputCls}
    />
  );

  switch (kind) {
    case 'gender': {
      const { sex, identity } = parseGender(value);
      return (
        <>
          <OptionSelect
            label="Sex"
            value={sex}
            options={GENDER_SEXES}
            onChange={(v) => onChange({ value: formatGender(v, identity) })}
          />
          <input
            type="text"
            aria-label="Gender identity"
            placeholder="Identity (optional)"
            value={identity}
            onChange={(e) => onChange({ value: formatGender(sex, e.target.value) })}
            className={fieldInputCls}
          />
        </>
      );
    }
    case 'language':
      return rawInput('Language tag, e.g. en or fr-CA');
    case 'timeZone':
      // A UTC offset or a non-IANA name can't be shown in the picker; it stays editable as text.
      if (value && !isValidZone(value)) return rawInput('Time zone');
      return (
        <TimeZonePicker
          ariaLabel={label}
          value={value}
          onChange={(zone) => onChange({
            value: zone,
            parameters: version === '4.0' ? parameters : withParam(parameters, 'VALUE', 'text'),
          })}
          className={fieldInputCls}
        />
      );
    case 'related': {
      const type = param(field, 'TYPE')?.split(',')[0]?.toLowerCase() ?? '';
      return (
        <>
          <OptionSelect
            label="Relation"
            value={type}
            options={[
              { value: '', label: 'Related' },
              ...RELATED_TYPES.map((t) => ({ value: t, label: t.charAt(0).toUpperCase() + t.slice(1) })),
            ]}
            onChange={(v) => setParam('TYPE', v)}
          />
          {/* A name is text; a reference to another card (a URI) is shown as stored */}
          {isTextValue(field) ? textInput('Name') : rawInput('URI')}
        </>
      );
    }
    case 'impp': {
      const { scheme, handle } = parseImpp(value);
      const service = param(field, 'X-SERVICE-TYPE');
      return (
        <>
          <OptionSelect
            label="Service"
            value={scheme}
            options={[
              ...IMPP_SCHEMES,
              ...(IMPP_SCHEMES.some((s) => s.value === scheme)
                ? []
                : [{ value: scheme, label: service ?? (scheme || 'No scheme') }]),
            ]}
            // A service name written for the old scheme would mislabel the new one.
            onChange={(v) => onChange({
              value: formatImpp(v, handle),
              parameters: withParam(parameters, 'X-SERVICE-TYPE', ''),
            })}
          />
          <input
            type="text"
            aria-label="Handle"
            placeholder="user@example.org"
            value={handle}
            onChange={(e) => onChange({ value: formatImpp(scheme, e.target.value) })}
            className={fieldInputCls}
          />
        </>
      );
    }
    case 'social':
      return (
        <>
          <OptionSelect
            label="Service"
            value={param(field, 'TYPE')?.toLowerCase() ?? ''}
            options={[{ value: '', label: 'Other' }, ...SOCIAL_SERVICES]}
            onChange={(v) => setParam('TYPE', v)}
          />
          {rawInput('https://…', 'url')}
        </>
      );
    case 'role':
      return textInput('e.g. Project lead');
    case 'expertise':
      return (
        <>
          {textInput('e.g. Bridges')}
          <OptionSelect
            label="Level"
            value={param(field, 'LEVEL')?.toLowerCase() ?? ''}
            options={EXPERTISE_LEVELS}
            onChange={(v) => setParam('LEVEL', v)}
          />
        </>
      );
    default:
      return rawInput('Value');
  }
}

/** A select of labelled options; a stored value it doesn't list is kept as an option. */
function OptionSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        'rounded-md border border-input bg-background px-2 py-1.5 text-xs text-foreground',
        'focus:outline-none focus:ring-2 focus:ring-ring shrink-0',
      )}
    >
      {!options.some((o) => o.value === value) && <option value={value}>{value}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function RemoveButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Remove"
      onClick={onClick}
      className="mt-1.5 rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive shrink-0"
    >
      <Trash2 className="h-3.5 w-3.5" />
    </button>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const inputCls = [
  'w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm text-foreground',
  'placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring',
].join(' ');

const labelCls = 'block text-xs text-muted-foreground mb-0.5';

/** An other field's input: it takes the row's free width, and wraps under a select when narrow. */
const fieldInputCls = cn(inputCls, 'flex-1 min-w-32');

const outlineBtnCls = [
  'rounded-md border border-input bg-background px-3 py-1.5 text-sm hover:bg-muted',
  'text-foreground focus:outline-none focus:ring-2 focus:ring-ring',
].join(' ');

function capitalize(s: string): string {
  if (!s) return s;
  const friendly: Record<string, string> = {
    CELL: 'Mobile', HOME: 'Home', WORK: 'Work', VOICE: 'Voice',
    FAX: 'Fax', OTHER: 'Other',
  };
  return friendly[s] ?? s.charAt(0) + s.slice(1).toLowerCase();
}
