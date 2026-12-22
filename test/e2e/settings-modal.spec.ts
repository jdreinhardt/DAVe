import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { login } from './helpers';

async function openSettings(page: Page) {
  await page.getByTitle('Settings').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe('Settings modal', () => {
  test.beforeEach(async ({ page }) => login(page));

  test('opens on the settings for the current view', async ({ page }) => {
    await page.goto('/calendar');
    let dialog = await openSettings(page);
    await expect(dialog.getByRole('button', { name: 'Calendar', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(dialog.getByText('Default view')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();

    await page.goto('/tasks');
    dialog = await openSettings(page);
    await expect(dialog.getByRole('button', { name: 'Tasks', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  test('About shows the license, source and third-party notices', async ({ page }) => {
    // The source link moved here from the sidebar footer.
    await expect(page.getByTitle('Source · AGPL-3.0')).toHaveCount(0);

    const dialog = await openSettings(page);
    await dialog.getByRole('button', { name: 'About', exact: true }).click();
    await expect(dialog.getByText(/^Version \d+\.\d+\.\d+/)).toBeVisible();
    await expect(dialog.getByRole('link', { name: 'Source code' })).toHaveAttribute(
      'href',
      /github\.com\/.+\/DAVe$/,
    );
    await expect(dialog.getByRole('link', { name: 'AGPL-3.0 license text' })).toHaveAttribute(
      'href',
      '/LICENSE.txt',
    );

    const list = dialog.getByRole('list', { name: 'Third-party packages' });
    await expect(list.getByText('react-dom', { exact: true })).toBeVisible();
    expect(await list.getByRole('listitem').count()).toBeGreaterThan(20);

    // The full texts are served with the app, outside /api, without signing in.
    const res = await page.request.get('/third-party-licenses.txt');
    expect(res.ok()).toBeTruthy();
    expect(await res.text()).toContain('react-dom');
    // And DAVe's own licence, which every copy of the program must carry.
    const own = await page.request.get('/LICENSE.txt');
    expect(own.ok()).toBeTruthy();
    expect(await own.text()).toContain('GNU AFFERO GENERAL PUBLIC LICENSE');
  });
});

test.describe('Settings on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test.beforeEach(async ({ page }) => login(page));

  test('is a full-screen sheet that opens on the current view and drills down', async ({
    page,
  }) => {
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'Open menu' }).click();
    const dialog = await openSettings(page);

    const box = await dialog.boundingBox();
    expect(box?.width).toBe(390);
    expect(box?.height).toBe(844);

    await expect(dialog.getByRole('heading', { name: 'Tasks' })).toBeVisible();
    await dialog.getByRole('button', { name: 'All settings' }).click();

    const sections = dialog.getByRole('navigation', { name: 'Settings sections' });
    await expect(sections.getByRole('button').last()).toHaveText('About');
    await sections.getByRole('button', { name: 'General' }).click();
    await expect(dialog.getByRole('heading', { name: 'General' })).toBeVisible();
    await expect(dialog.getByText('Time zone')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeVisible();
  });
});
