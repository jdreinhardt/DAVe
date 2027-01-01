/**
 * The strip of the collection's colour across the top of a detail pane or form,
 * so an item shows which calendar or address book it belongs to. Grey when the
 * collection has no colour.
 */
export default function AccentBar({ color }: { color: string | null | undefined }) {
  return (
    <div
      aria-hidden
      className="h-1.5 w-full shrink-0"
      style={{ backgroundColor: color || '#6C757D' }}
    />
  );
}
