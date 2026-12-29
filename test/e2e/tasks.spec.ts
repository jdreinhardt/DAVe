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
    await deleteTask(page, uid);

    // Created through the API: the test is about the stored trigger, not date entry.
    const cals = await (await page.request.get('/api/calendars')).json();
    const list = Array.isArray(cals) ? cals : (cals.calendars ?? []);
    const cal =
      list.find((c: { components?: string[] }) => (c.components ?? []).includes('VTODO')) ??
      list[0];
    const created = await page.request.post('/api/tasks', {
      data: {
        data: {
          uid,
          summary: title,
          description: '',
          status: 'NEEDS-ACTION',
          priority: null,
          dtstart: null,
          due: '2027-01-15',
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
