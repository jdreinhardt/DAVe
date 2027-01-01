import { test, expect } from '@playwright/test';
import { login } from './helpers';

const TITLE = 'E2E Agenda Event';

test.describe('Calendar agenda', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/calendar');
    await expect(page.locator('.fc-view-harness')).toBeVisible();
    // The calendar list must have loaded for `n` to have somewhere to create.
    await expect(page.getByRole('checkbox', { name: 'Personal' })).toBeVisible();
    await page.getByRole('button', { name: 'Agenda', exact: true }).click();
    await expect(page.locator('.fc-list')).toBeVisible();
  });

  test.afterEach(async ({ page }) => {
    // Leave the remembered view as the other specs expect to find it.
    await page.getByRole('button', { name: 'Month', exact: true }).click();
  });

  test('lists upcoming events and opens them', async ({ page }) => {
    // Focus the page without clicking into the list, where a row would open.
    await page.locator('[data-calendar-title]').click();
    await page.keyboard.press('n');
    await page.getByPlaceholder('Event title').fill(TITLE);
    await page.getByRole('button', { name: 'Create' }).click();

    // A new event starts within the next half hour, so it is on this page.
    const row = page.locator('.fc-list-event').filter({ hasText: TITLE });
    await expect(row).toBeVisible();

    await row.locator('.fc-list-event-title').click();
    await page.getByTitle('Delete event').click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(row).toHaveCount(0);
  });

  test('pages by two weeks and comes back to today', async ({ page }) => {
    const title = page.locator('[data-calendar-title]');
    const today = page.getByRole('button', { name: 'Today' });
    // It opens on today, so Today has nothing to do.
    await expect(today).toBeDisabled();
    const first = await title.textContent();

    await page.getByRole('button', { name: 'Next' }).click();
    await expect(title).not.toHaveText(first ?? '');
    await expect(today).toBeEnabled();

    // The view is remembered across a reload.
    await page.reload();
    await expect(page.locator('.fc-list')).toBeVisible();

    await page.getByRole('button', { name: 'Today' }).click();
    await expect(title).toHaveText(first ?? '');
    await expect(today).toBeDisabled();
  });
});
