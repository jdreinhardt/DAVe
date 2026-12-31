import { test, expect } from '@playwright/test';
import { login } from './helpers';

const FIRST = 'E2E';
const LAST = 'TestContact';
const FULL = `${FIRST} ${LAST}`;
const EDITED_LAST = 'TestContactEdited';
const EDITED_FULL = `${FIRST} ${EDITED_LAST}`;

/**
 * First matching row. The list renders an optimistic placeholder alongside the
 * saved contact for a beat after a write, so a bare locator is briefly ambiguous.
 */
const contactRow = (page: import('@playwright/test').Page, name: string) =>
  page.getByRole('button', { name: new RegExp(name) }).first();

test.describe('Contacts', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/contacts');
    await expect(page.getByPlaceholder('Search contacts…')).toBeVisible();
  });

  test('create a contact', async ({ page }) => {
    await page.getByRole('button', { name: 'New contact', exact: true }).click();
    await page.getByPlaceholder('First').fill(FIRST);
    await page.getByPlaceholder('Last').fill(LAST);
    await page.getByRole('button', { name: 'Save' }).click();

    // Contact appears in the list
    await expect(contactRow(page, FULL)).toBeVisible();
  });

  test('view contact details', async ({ page }) => {
    // Assumes the contact from the previous test (or re-creates)
    await contactRow(page, FULL).click();
    await expect(page.getByRole('heading', { name: FULL })).toBeVisible();
  });

  test('edit a contact', async ({ page }) => {
    await contactRow(page, FULL).click();
    // exact: the sidebar's address-book row has an "Edit Contacts" button.
    await page.getByRole('button', { name: 'Edit', exact: true }).click();

    const lastField = page.getByPlaceholder('Last');
    await lastField.fill(EDITED_LAST);
    await page.getByRole('button', { name: 'Save' }).click();

    // Updated name visible in list
    await expect(contactRow(page, EDITED_FULL)).toBeVisible();
  });

  test('shift-click selects a range, and Esc clears it', async ({ page }) => {
    // Last names that sort next to each other, so nothing else lands inside the range.
    const names = ['E2E RangeA', 'E2E RangeB', 'E2E RangeC'];
    for (const name of names) {
      const [first, last] = name.split(/ (?=\S+$)/) as [string, string];
      await page.getByRole('button', { name: 'New contact', exact: true }).click();
      await page.getByPlaceholder('First').fill(first);
      await page.getByPlaceholder('Last').fill(last);
      await page.getByRole('button', { name: 'Save' }).click();
      // The saved contact opens once the server has it (the row shows sooner).
      await expect(page.getByRole('heading', { name })).toBeVisible();
    }
    await page.keyboard.press('Escape');

    await page.getByRole('checkbox', { name: `Select ${names[0]}` }).check();
    await contactRow(page, names[2]!).click({ modifiers: ['Shift'] });
    await expect(page.getByText('3 contacts selected')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.getByText('3 contacts selected')).not.toBeVisible();

    // Clean up through the row menu.
    for (const name of names) {
      await contactRow(page, name).hover();
      await contactRow(page, name).getByRole('button', { name: 'Contact actions' }).click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
      await expect(contactRow(page, name)).not.toBeVisible();
    }
  });

  test('delete a contact', async ({ page }) => {
    await contactRow(page, EDITED_FULL).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();

    // Confirmation dialog
    await expect(page.getByRole('heading', { name: 'Delete contact' })).toBeVisible();
    await page.getByRole('button', { name: 'Delete', exact: true }).last().click();

    // Contact is gone
    await expect(contactRow(page, EDITED_FULL)).not.toBeVisible();
  });
});
