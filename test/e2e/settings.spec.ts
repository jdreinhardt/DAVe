import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { login } from './helpers';

/**
 * Opens the settings modal from the sidebar, switches to the given tab and
 * returns the dialog. Scoping to the dialog matters on the Calendar tab, where
 * FullCalendar's own toolbar repeats the Month / Week / Day button labels.
 */
async function openSettings(page: Page, tab: string) {
  await page.getByTitle('Settings').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: tab, exact: true }).click();
  return dialog;
}

/**
 * Puts the view and date-format settings back to their shipped defaults, server-side.
 *
 * Runs before as well as after each test: these settings live on the account, so
 * a test must not depend on what the previous one left behind, and must not leak
 * its own choice into every spec that logs in afterwards.
 */
async function resetViewSettings(page: Page): Promise<void> {
  const res = await page.request.get('/api/settings');
  if (!res.ok()) return;
  await page.request.put('/api/settings', {
    data: {
      ...(await res.json()),
      homeView: 'contacts',
      calendarDefaultView: 'dayGridMonth',
      weekStart: 'auto',
      timeFormat: 'auto',
      timeZone: 'auto',
      updatedAt: Date.now(),
    },
  });
}

test.describe('Settings', () => {
  test.beforeEach(async ({ page }) => resetViewSettings(page));
  test.afterEach(async ({ page }) => resetViewSettings(page));

  test('"/" redirects to the configured home view', async ({ page }) => {
    await login(page);

    const dialog = await openSettings(page, 'General');
    await dialog.locator('#home-view').selectOption('calendar');
    await dialog.getByRole('button', { name: 'Save' }).click();

    await page.goto('/');
    await expect(page).toHaveURL(/\/calendar/);
  });

  test('week start and clock settings reach the calendar and the date pickers', async ({ page }) => {
    await login(page);

    // Both follow the browser until switched off; the test browser is en-US,
    // so that is a Sunday-first week on a 12-hour clock.
    const dialog = await openSettings(page, 'General');
    await dialog.getByRole('switch', { name: /Follow the browser \(Sunday\)/ }).click();
    await dialog.getByRole('button', { name: 'Monday', exact: true }).click();
    await dialog.getByRole('switch', { name: /Follow the browser \(12-hour\)/ }).click();
    await dialog.getByRole('button', { name: /^24-hour/ }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();

    await page.goto('/calendar');
    await expect(page.locator('.fc-col-header-cell').first()).toHaveText(/Mon/);

    await page.getByRole('button', { name: 'Week', exact: true }).click();
    await expect(page.locator('.fc-timegrid-slot-label').filter({ hasText: '13:00' })).toHaveCount(1);

    // The event form's start field: 24-hour time, and a Monday-first month grid.
    await page.locator('.fc-view-harness').click();
    await page.keyboard.press('n');
    await expect(page.getByPlaceholder('Event title')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Start time' })).toHaveValue(/^\d{2}:\d{2}$/);
    await page.getByRole('button', { name: 'Choose start date' }).click();
    const picker = page.getByRole('dialog', { name: 'Choose start date' });
    await expect(picker.getByRole('columnheader').first()).toHaveText('Mon');

    // Escape closes the picker and leaves the event form open.
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(page.getByPlaceholder('Event title')).toBeVisible();
  });

  test('the calendar opens in the configured default view', async ({ page }) => {
    await login(page);

    const dialog = await openSettings(page, 'Calendar');
    // Saving a default also clears the remembered last-used view, so the choice
    // takes effect on the next visit rather than losing to the sticky value.
    await dialog.getByRole('button', { name: 'Week', exact: true }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();

    await page.goto('/calendar');
    await expect(page.locator('.fc-timeGridWeek-view')).toBeVisible();
  });
});

test.describe('Time zone setting', () => {
  // Pin the browser's zone so "follow the browser" means the same thing everywhere.
  test.use({ timezoneId: 'America/New_York' });
  test.beforeEach(async ({ page }) => resetViewSettings(page));
  test.afterEach(async ({ page }) => resetViewSettings(page));

  const TITLE = 'E2E Zone Event';

  async function jumpToMarch10(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'Jump to date' }).click();
    const picker = page.getByRole('dialog', { name: 'Jump to date' });
    await picker.getByRole('combobox', { name: 'Year' }).click();
    await picker.getByRole('option', { name: '2027' }).click();
    await picker.getByLabel('Month', { exact: true }).selectOption({ label: 'March' });
    await picker.getByRole('button', { name: 'Wednesday, March 10, 2027' }).click();
    await expect(page.locator('[data-calendar-title]')).toHaveText(/March 2027/);
  }

  async function openEventPopup(page: Page) {
    await page.locator('.fc-event-title').filter({ hasText: TITLE }).first().click();
    const deleteButton = page.getByTitle('Delete event');
    await expect(deleteButton).toBeVisible();
    return deleteButton;
  }

  test('times show in the chosen zone and events keep theirs', async ({ page }) => {
    await login(page);

    const dialog = await openSettings(page, 'General');
    await dialog.getByRole('switch', { name: /Follow the browser \(America\/New York\)/ }).click();
    const zone = dialog.getByRole('combobox', { name: 'Time zone' });
    await zone.fill('tokyo');
    await zone.press('Enter');
    await expect(zone).toHaveValue('Asia/Tokyo');
    await dialog.getByRole('button', { name: 'Save' }).click();

    // Create an event at 23:00 on March 10 Tokyo time: 14:00 UTC, 09:00 in New
    // York (still EST), so it sits on the same day in both zones.
    await page.goto('/calendar');
    await expect(page.getByRole('checkbox', { name: 'Personal' })).toBeVisible();
    await page.locator('.fc-view-harness').click();
    await page.keyboard.press('n');
    await page.getByPlaceholder('Event title').fill(TITLE);
    // The click that focused the month grid may have opened an all-day form.
    await page.getByRole('checkbox', { name: 'All day' }).setChecked(false);
    for (const [field, time] of [
      ['Start', '11:00 PM'],
      ['End', '11:30 PM'],
    ] as const) {
      const date = page.getByRole('textbox', { name: field, exact: true });
      await date.fill('3/10/2027');
      await date.blur();
      const timeField = page.getByRole('combobox', { name: `${field} time` });
      await timeField.fill(time);
      await timeField.blur();
    }
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByPlaceholder('Event title')).toBeHidden();

    await jumpToMarch10(page);
    await openEventPopup(page);
    await expect(page.getByText(/Wed, Mar 10, 2027.*11:00\s?PM/)).toBeVisible();
    // Written in the display zone, so there is no other zone to mention.
    await expect(page.getByText(/^Originally:/)).toHaveCount(0);
    await page.goto('/calendar');

    // Back to the browser's zone: the same event, shown in New York time, with
    // the zone it was written in alongside.
    const again = await openSettings(page, 'General');
    await again.getByRole('switch', { name: /Follow the browser \(America\/New York\)/ }).click();
    await again.getByRole('button', { name: 'Save' }).click();

    await page.goto('/calendar');
    await jumpToMarch10(page);
    const deleteButton = await openEventPopup(page);
    await expect(page.getByText(/Wed, Mar 10, 2027.*9:00\s?AM/)).toBeVisible();
    await expect(page.getByText(/Originally: 11:00\s?PM Asia\/Tokyo/)).toBeVisible();

    await deleteButton.click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.locator('.fc-event-title').filter({ hasText: TITLE })).toHaveCount(0);
  });
});
