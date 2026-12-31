import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { listRow, login } from './helpers';

const TASK_TITLE = 'E2E Test Task';
const EDITED_TITLE = 'E2E Test Task Edited';

/** Delete a task through the API if it exists, e.g. left over from an aborted run. */
async function deleteTask(page: Page, uid: string): Promise<void> {
  const res = await page.request.get(`/api/tasks/${uid}`);
  if (!res.ok()) return;
  const task = await res.json();
  await page.request.delete(`/api/tasks/${uid}?etag=${encodeURIComponent(task.etag)}`);
}

/**
 * Create a task with only a due date through the API, replacing one left over:
 * the reminder tests are about the stored trigger, not date entry.
 */
async function createDueTask(page: Page, uid: string, title: string, due: string): Promise<void> {
  await deleteTask(page, uid);
  const cals = await (await page.request.get('/api/calendars')).json();
  const list = Array.isArray(cals) ? cals : (cals.calendars ?? []);
  const cal =
    list.find((c: { components?: string[] }) => (c.components ?? []).includes('VTODO')) ?? list[0];
  const created = await page.request.post('/api/tasks', {
    data: {
      data: {
        uid,
        summary: title,
        description: '',
        status: 'NEEDS-ACTION',
        priority: null,
        dtstart: null,
        due,
        completed: null,
        percentComplete: null,
        lastModified: null,
        categories: [],
        relations: [],
        collectionUrl: cal.url,
        alarms: [],
        rrule: null,
      },
    },
  });
  expect(created.ok()).toBe(true);
}

test.describe('Tasks', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/tasks');
    // Wait for the task toolbar to be visible (confirms the page loaded with collections)
    await expect(page.getByRole('button', { name: 'New task' })).toBeVisible();
  });

  test('create a task', async ({ page }) => {
    await page.getByRole('button', { name: 'New task' }).click();

    const titleInput = page.getByPlaceholder('Task title');
    await expect(titleInput).toBeVisible();
    await titleInput.fill(TASK_TITLE);
    await page.getByRole('button', { name: 'Create task' }).click();

    // Task appears in the list
    await expect(listRow(page, TASK_TITLE)).toBeVisible();
  });

  test('mark a task complete', async ({ page }) => {
    await listRow(page, TASK_TITLE).getByLabel('Mark complete').click();

    // Completing a task moves it out of the active list into the collapsed
    // "Show N completed" disclosure, which is closed by default.
    await expect(listRow(page, TASK_TITLE)).not.toBeVisible();
    await page.getByRole('button', { name: /Show \d+ completed/ }).click();

    const completedRow = listRow(page, TASK_TITLE);
    await expect(completedRow.getByLabel('Mark incomplete')).toBeVisible();

    // Restore to active for subsequent tests
    await completedRow.getByLabel('Mark incomplete').click();
    await expect(listRow(page, TASK_TITLE).getByLabel('Mark complete')).toBeVisible();
  });

  test('edit a task', async ({ page }) => {
    // Click task title to open detail, then click Edit
    await listRow(page, TASK_TITLE).click();
    await expect(page.getByLabel('Edit task')).toBeVisible();
    await page.getByLabel('Edit task').click();

    const titleInput = page.getByPlaceholder('Task title');
    await expect(titleInput).toBeVisible();
    await titleInput.fill(EDITED_TITLE);
    await page.getByRole('button', { name: 'Save' }).click();

    await expect(listRow(page, EDITED_TITLE)).toBeVisible();
  });

  // #73: a refusal used to read "Failed to save task. Please try again.", which
  // retrying can't fix.
  test('a save the server refuses says why', async ({ page }) => {
    const reason = 'This list no longer exists. Reload and try again.';
    await page.route('**/api/tasks/*', (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill({ status: 404, json: { error: reason, statusCode: 404 } })
        : route.fallback(),
    );
    await listRow(page, EDITED_TITLE).click();
    await page.getByLabel('Edit task').click();
    await page.getByPlaceholder('Task title').fill('Refused title');
    await page.getByRole('button', { name: 'Save' }).click();

    await expect(page.getByText(reason)).toBeVisible();
    await expect(page.getByText('Failed to save task')).not.toBeVisible();
  });

  // #39: removing the last reminder used to keep it, since an empty alarm list
  // was read as "alarms not sent".
  test('remove every reminder from a task', async ({ page }) => {
    const title = 'E2E Reminder Task';
    // Creating or saving leaves the task selected with its detail pane open (a
    // row click would toggle it shut), so the pane's buttons are used directly.
    const reopen = async () => {
      await page.getByLabel('Edit task').click();
      await expect(page.getByPlaceholder('Task title')).toBeVisible();
    };

    await page.getByRole('button', { name: 'New task' }).click();
    await page.getByPlaceholder('Task title').fill(title);
    // A reminder needs a date to count from (#42). ISO reads the same in any locale.
    const due = page.getByLabel('Due', { exact: true });
    await due.fill('2027-01-15');
    await due.press('Enter');
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('button', { name: 'Add reminder' }).click();
    await page.getByRole('button', { name: 'Add reminder' }).click();
    await page.getByRole('button', { name: 'Create task' }).click();
    await expect(listRow(page, title)).toBeVisible();

    await reopen();
    const remove = page.getByRole('button', { name: 'Remove reminder' });
    await expect(remove).toHaveCount(2);
    await remove.first().click();
    await remove.first().click();
    await expect(remove).toHaveCount(0);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByPlaceholder('Task title')).not.toBeVisible();

    await reopen();
    // The form opens expanded when the task has reminders, so this is collapsed.
    await expect(page.getByRole('button', { name: 'Fewer options' })).toHaveCount(0);
    await page.getByRole('button', { name: 'More options' }).click();
    await expect(page.getByRole('button', { name: 'Add reminder' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove reminder' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Cancel' }).click();

    await page.getByLabel('Delete task').click();
    await page.getByRole('button', { name: 'Delete' }).last().click();
    await expect(listRow(page, title)).not.toBeVisible();
  });

  // #42: a new reminder was written relative to DTSTART, which a task with only a
  // due date doesn't have, so other clients could ignore it (RFC 5545 §3.8.6.3).
  test('a reminder on a task with only a due date counts from the due date', async ({ page }) => {
    const uid = 'e2e-reminder-due';
    const title = 'E2E Due Reminder Task';
    // A timed due: an all-day one gets a time-of-day reminder (#54, below).
    await createDueTask(page, uid, title, '2027-01-15T17:00:00.000Z');

    await page.reload();
    await listRow(page, title).click();
    await page.getByLabel('Edit task').click();
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('button', { name: 'Add reminder' }).click();
    const anchor = page.getByLabel('Counts from');
    await expect(anchor).toHaveValue('END');
    await expect(anchor.locator('option:checked')).toHaveText('before due');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByPlaceholder('Task title')).not.toBeVisible();

    const stored = await (await page.request.get(`/api/tasks/${uid}`)).json();
    expect(stored.data.alarms).toEqual([
      expect.objectContaining({ action: 'DISPLAY', trigger: '-PT15M', related: 'END' }),
    ]);

    await deleteTask(page, uid);
  });

  // #54: an all-day due counts from midnight at the start of its day, so the old
  // default of 15 minutes before fired at 23:45 the night before.
  test('a reminder on an all-day due date fires at a time on a day', async ({ page }) => {
    const uid = 'e2e-reminder-all-day';
    const title = 'E2E All-day Reminder Task';
    await createDueTask(page, uid, title, '2027-01-15');

    await page.reload();
    await listRow(page, title).click();
    await page.getByLabel('Edit task').click();
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('button', { name: 'Add reminder' }).click();
    // The default, 09:00 on the due date, is checked in the stored trigger below:
    // the time field's text follows the clock setting.
    await expect(page.getByLabel('Reminder day').locator('option:checked')).toHaveText('day of');
    await expect(page.getByLabel('Counts from').locator('option:checked')).toHaveText('due');
    // A second one at 21:00 the day before. "21:00" reads the same on either clock.
    await page.getByRole('button', { name: 'Add reminder' }).click();
    await page.getByLabel('Reminder day').last().selectOption({ label: 'day before' });
    const time = page.getByRole('combobox', { name: 'Reminder time' }).last();
    await time.fill('21:00');
    await time.press('Enter');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByPlaceholder('Task title')).not.toBeVisible();

    const stored = await (await page.request.get(`/api/tasks/${uid}`)).json();
    expect(stored.data.due).toBe('2027-01-15');
    expect(stored.data.alarms).toEqual([
      expect.objectContaining({ action: 'DISPLAY', trigger: 'PT9H', related: 'END' }),
      expect.objectContaining({ action: 'DISPLAY', trigger: '-PT3H', related: 'END' }),
    ]);

    await deleteTask(page, uid);
  });

  test('delete a task', async ({ page }) => {
    await listRow(page, EDITED_TITLE).click();
    await expect(page.getByLabel('Delete task')).toBeVisible();
    await page.getByLabel('Delete task').click();

    // Confirmation dialog
    await expect(page.getByText('Delete task?')).toBeVisible();
    // No children, so button says "Delete"
    await page.getByRole('button', { name: 'Delete' }).last().click();

    await expect(listRow(page, EDITED_TITLE)).not.toBeVisible();
  });
});
