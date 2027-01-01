import { describe, it, expect } from 'vitest';
import type { ContactJson } from '@dave/shared';
import { applyBulkEdit } from '../components/BulkEditModal';
import { emptyContactJson } from '../components/ContactEditForm';
import { mergeContactData } from '../components/MergeContactsModal';

const tagged = (...categories: string[]): ContactJson => ({ ...emptyContactJson(), categories });

describe('contact tags in bulk edits and merges', () => {
  it('adds tags a contact lacks, once, after its own', () => {
    const out = applyBulkEdit(tagged('Work', 'Gym'), {
      field: 'categories',
      op: 'add',
      values: ['Gym', 'Family'],
    });
    expect(out.categories).toEqual(['Work', 'Gym', 'Family']);
  });

  it('removes only the named tags, and clears them all', () => {
    const c = tagged('Work', 'Gym', 'Family');
    expect(
      applyBulkEdit(c, { field: 'categories', op: 'remove', values: ['Gym', 'Nope'] }).categories,
    ).toEqual(['Work', 'Family']);
    expect(applyBulkEdit(c, { field: 'categories', op: 'clear' }).categories).toEqual([]);
  });

  it("keeps both contacts' tags when merging", () => {
    // Before tags were modeled, the second contact's CATEGORIES were lost on a merge.
    const merged = mergeContactData([tagged('Work', 'Gym'), tagged('Gym', 'Family')], 0, {});
    expect(merged.categories).toEqual(['Work', 'Gym', 'Family']);
  });
});
