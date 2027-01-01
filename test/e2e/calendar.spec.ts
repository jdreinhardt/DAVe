import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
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
    await page.getByRole('button', { name: 'Next' }).click();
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
    await expect(page.locator('[data-calendar-title]')).toHaveText(/March 2027/);
  });

  test('the toolbar New event button opens the form', async ({ page }) => {
    await page.getByRole('button', { name: 'New event' }).click();
    await expect(page.getByPlaceholder('Event title')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByPlaceholder('Event title')).toBeHidden();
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

  // #70: an all-day event's start counts from midnight at the start of its day,
  // so the old default of 15 minutes before fired at 23:45 the night before.
  test('a reminder on an all-day event fires at a time on a day', async ({ page }) => {
    const title = 'E2E All-day Reminder Event';
    const cals: { id: string; components?: string[] }[] = await (
      await page.request.get('/api/calendars')
    ).json();
    const cal = cals.find((c) => (c.components ?? []).includes('VEVENT')) ?? cals[0]!;
    const listEvents = async () => {
      const res = await page.request.get(
        `/api/calendars/${encodeURIComponent(cal.id)}/events` +
          `?start=2027-01-01T00:00:00.000Z&end=2027-02-01T00:00:00.000Z`,
      );
      const events: StoredEvent[] = await res.json();
      return events.filter((e) => e.data.summary === title);
    };
    await deleteEvents(page, await listEvents());

    // Created through the API: the test is about the stored trigger, not date entry.
    const created = await page.request.post(`/api/calendars/${encodeURIComponent(cal.id)}/events`, {
      data: {
        data: {
          uid: 'e2e-all-day-reminder-event',
          summary: title,
          description: '',
          location: '',
          start: '2027-01-15',
          end: '2027-01-16',
          allDay: true,
          tzid: null,
          recurrenceRule: null,
          recurrenceId: null,
          alarms: [],
          attendees: [],
          calendarId: cal.id,
          color: null,
        },
      },
    });
    expect(created.ok()).toBe(true);
    // The page loaded its events before the API created this one. Jumping to another
    // month would fetch them again, but in January 2027 the jump stays in the month
    // already shown, so reload.
    await page.reload();
    await expect(page.locator('.fc-view-harness')).toBeVisible();

    await page.getByRole('button', { name: 'Jump to date' }).click();
    const picker = page.getByRole('dialog', { name: 'Jump to date' });
    await picker.getByRole('combobox', { name: 'Year' }).click();
    await picker.getByRole('option', { name: '2027' }).click();
    await picker.getByLabel('Month', { exact: true }).selectOption({ label: 'January' });
    await picker.getByRole('button', { name: 'Friday, January 15, 2027' }).click();
    await page.locator('.fc-event-title').filter({ hasText: title }).first().click();
    await page.getByTitle('Edit event').click();

    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    // The default, 09:00 on the day, is checked in the stored trigger below:
    // the time field's text follows the clock setting.
    await expect(page.getByLabel('Reminder day').locator('option:checked')).toHaveText(
      'on the day',
    );
    // A second one at 21:00 the day before. "21:00" reads the same on either clock.
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByLabel('Reminder day').last().selectOption({ label: 'day before' });
    const time = page.getByRole('combobox', { name: 'Reminder time' }).last();
    await time.fill('21:00');
    await time.press('Enter');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByPlaceholder('Event title')).not.toBeVisible();

    const [stored] = await listEvents();
    expect(stored!.data.alarms).toEqual([
      expect.objectContaining({ action: 'DISPLAY', trigger: 'PT9H', related: 'START' }),
      expect.objectContaining({ action: 'DISPLAY', trigger: '-PT3H', related: 'START' }),
    ]);

    await deleteEvents(page, await listEvents());
  });
});

interface StoredEvent {
  id: string;
  etag: string;
  calendarId: string;
  data: { summary: string; alarms: unknown[] };
}

async function deleteEvents(page: Page, events: StoredEvent[]): Promise<void> {
  for (const ev of events) {
    await page.request.delete(
      `/api/events/${encodeURIComponent(ev.id)}` +
        `?calendarId=${encodeURIComponent(ev.calendarId)}&etag=${encodeURIComponent(ev.etag)}`,
    );
  }
}
