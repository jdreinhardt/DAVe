import { test, expect } from '@playwright/test';
import { login } from './helpers';

const EVENT_TITLE = 'E2E Test Event';
const EDITED_TITLE = 'E2E Test Event Edited';

test.describe('Calendar events', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/calendar');
    // Wait for FullCalendar to render
    await expect(page.locator('.fc-view-harness')).toBeVisible();
    // ...and for the calendar list. The grid renders before it arrives, and until
    // it does the `n` shortcut has no calendar to create in and does nothing. The
    // sidebar reads the same query, so its seeded calendar showing up means the
    // page has the list too. Without this the create test raced the load and
    // failed intermittently on slower servers.
    await expect(page.getByRole('checkbox', { name: 'Personal' })).toBeVisible();
  });

  test('today is inert while the view already shows today', async ({ page }) => {
    const today = page.getByRole('button', { name: 'Today' });
    await expect(today).toBeDisabled();
    await page.locator('.fc-next-button').click();
    await expect(today).toBeEnabled();
  });

  test('jump to date moves the calendar', async ({ page }) => {
    // Desktop opens DAVe's own picker (phones get the native one; see mobile-nav.spec).
    await page.getByRole('button', { name: 'Jump to date' }).click();
    const picker = page.getByRole('dialog', { name: 'Jump to date' });
    await picker.getByRole('combobox', { name: 'Year' }).click();
    await picker.getByRole('option', { name: '2027' }).click();
    await picker.getByLabel('Month', { exact: true }).selectOption({ label: 'March' });
    await picker.getByRole('button', { name: 'Monday, March 15, 2027' }).click();

    await expect(picker).toBeHidden();
    await expect(page.locator('.fc-toolbar-title')).toHaveText(/March 2027/);
  });

  test('create an event via keyboard shortcut', async ({ page }) => {
    // Press n with focus on the calendar body (not an input)
    await page.locator('.fc-view-harness').click();
    await page.keyboard.press('n');

    const titleInput = page.getByPlaceholder('Event title');
    await expect(titleInput).toBeVisible();
    await titleInput.fill(EVENT_TITLE);
    await page.getByRole('button', { name: 'Create' }).click();

    // Event appears in the calendar
    await expect(page.locator('.fc-event-title').filter({ hasText: EVENT_TITLE })).toBeVisible();
  });

  test('edit an event', async ({ page }) => {
    // Open the event popup by clicking the event
    await page.locator('.fc-event-title').filter({ hasText: EVENT_TITLE }).first().click();
    await expect(page.getByTitle('Edit event')).toBeVisible();
    await page.getByTitle('Edit event').click();

    const titleInput = page.getByPlaceholder('Event title');
    await expect(titleInput).toBeVisible();
    await titleInput.fill(EDITED_TITLE);
    await page.getByRole('button', { name: 'Save' }).click();

    await expect(page.locator('.fc-event-title').filter({ hasText: EDITED_TITLE })).toBeVisible();
  });

  test('delete an event', async ({ page }) => {
    await page.locator('.fc-event-title').filter({ hasText: EDITED_TITLE }).first().click();
    await expect(page.getByTitle('Delete event')).toBeVisible();
    await page.getByTitle('Delete event').click();

    // Confirmation dialog
    await expect(page.getByText('Delete event?')).toBeVisible();
    // exact: the popup toolbar's icon button is named "Delete event".
    await page.getByRole('button', { name: 'Delete', exact: true }).click();

    await expect(page.locator('.fc-event-title').filter({ hasText: EDITED_TITLE })).not.toBeVisible();
  });
});
