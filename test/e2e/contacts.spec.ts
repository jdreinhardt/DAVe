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

// Opens a contact by its name: the middle of a row can be an email or phone cell,
// which opens the mail app or a Call menu instead.
const openContact = (page: import('@playwright/test').Page, name: string) =>
  contactRow(page, name).getByText(name, { exact: true }).click();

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
    await openContact(page, FULL);
    await expect(page.getByRole('heading', { name: FULL })).toBeVisible();
  });

  test('edit a contact', async ({ page }) => {
    await openContact(page, FULL);
    // exact: the sidebar's address-book row has an "Edit Contacts" button.
    await page.getByRole('button', { name: 'Edit', exact: true }).click();

    const lastField = page.getByPlaceholder('Last');
    await lastField.fill(EDITED_LAST);
    await page.getByRole('button', { name: 'Save' }).click();

    // Updated name visible in list
    await expect(contactRow(page, EDITED_FULL)).toBeVisible();
  });

  test("a row's menu opens the contact for editing", async ({ page }) => {
    const row = contactRow(page, EDITED_FULL);
    await row.hover();
    await row.getByRole('button', { name: 'Contact actions' }).click();
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await expect(page.getByPlaceholder('Last')).toHaveValue(EDITED_LAST);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByPlaceholder('Last')).toHaveCount(0);
  });

  test('the toolbar menu imports, exports, and sets columns and sort', async ({ page }) => {
    const NAME = 'E2E MenuImport';
    const ORG = 'E2E Zeta Org';
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'UID:e2e-menu-import',
      `FN:${NAME}`,
      'N:MenuImport;E2E;;;',
      `ORG:${ORG}`,
      'END:VCARD',
      '',
    ].join('\r\n');
    const openMenu = () => page.getByRole('button', { name: 'More options' }).click();
    // With one address book the item acts at once; with several it opens a picker.
    const chooseBookIfAsked = async (title: string, done: Promise<unknown>) => {
      const picker = page.getByText(title, { exact: true });
      const first = await Promise.race([
        done.then(() => 'done'),
        picker.waitFor().then(
          () => 'picker',
          () => 'done',
        ),
      ]);
      if (first === 'picker') await page.getByRole('menu').getByRole('menuitem').first().click();
    };
    const row = contactRow(page, NAME);
    const headers = page.locator('[data-column-headers] [data-column]');
    const header = (label: string) => headers.filter({ hasText: label });
    // Into the left half of a header: the dragged column goes before it.
    const dropBefore = { targetPosition: { x: 4, y: 4 } };

    try {
      await openMenu();
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('menuitem', { name: /^Import/ }).click();
      await chooseBookIfAsked('Import into', chooser);
      await (
        await chooser
      ).setFiles({ name: 'e2e.vcf', mimeType: 'text/vcard', buffer: Buffer.from(vcf) });
      await expect(row).toBeVisible();
      // Organization is a default column.
      await expect(row).toContainText(ORG);

      // Dragging a header moves its column.
      await expect(headers).toHaveText(['Email', 'Phone', 'Organization']);
      await header('Phone').dragTo(header('Email'), dropBefore);
      await expect(headers).toHaveText(['Phone', 'Email', 'Organization']);

      await openMenu();
      await page.getByRole('menuitemcheckbox', { name: 'Organization' }).click();
      await page.keyboard.press('Escape');
      await expect(row).not.toContainText(ORG);

      // Sorting by organization lists it under its organization's heading.
      await page.getByLabel('Sort by', { exact: true }).selectOption('organization');
      await expect(page.getByText(ORG, { exact: true })).toBeVisible();

      await openMenu();
      const download = page.waitForEvent('download');
      await page.getByRole('menuitem', { name: /^Export address book/ }).click();
      await chooseBookIfAsked('Export address book', download);
      expect((await download).suggestedFilename()).toMatch(/\.vcf$/);
    } finally {
      // Settings are per user and shared by every spec: put them back.
      await page.getByLabel('Sort by', { exact: true }).selectOption('last');
      await openMenu();
      const org = page.getByRole('menuitemcheckbox', { name: 'Organization' });
      if ((await org.getAttribute('aria-checked')) === 'false') await org.click();
      await page.keyboard.press('Escape');
      if ((await headers.first().textContent()) === 'Phone') {
        await header('Email').dragTo(header('Phone'), dropBefore);
        await expect(headers).toHaveText(['Email', 'Phone', 'Organization']);
      }
      if (await row.isVisible()) {
        await row.hover();
        await row.getByRole('button', { name: 'Contact actions' }).click();
        await page.getByRole('menuitem', { name: 'Delete' }).click();
        await page.getByRole('button', { name: 'Delete' }).last().click();
        await expect(row).not.toBeVisible();
      }
    }
  });

  test('sorts by any column, from the toolbar or by clicking its header', async ({ page }) => {
    const card = (n: string, email: string, bday: string) =>
      [
        'BEGIN:VCARD',
        'VERSION:3.0',
        `UID:e2e-sort-${n}`,
        `FN:E2E Sort ${n}`,
        `N:Sort ${n};E2E;;;`,
        `EMAIL:${email}`,
        `BDAY:${bday}`,
        'END:VCARD',
        '',
      ].join('\r\n');
    const vcf =
      card('One', 'one@e2e-sort-b.test', '1990-03-10') +
      card('Two', 'two@e2e-sort-a.test', '1985-11-02');
    const books = (await (await page.request.get('/api/addressbooks')).json()) as { id: string }[];
    const bookId = books[0]!.id;
    expect(
      (await page.request.post(`/api/addressbooks/${bookId}/import`, { data: { vcf } })).ok(),
    ).toBe(true);
    await page.reload();

    const sortBy = page.getByLabel('Sort by', { exact: true });
    const headers = page.locator('[data-column-headers]');
    const group = (label: string) => page.locator(`[data-group="${label}"]`);
    try {
      // A header click sorts by its column; a second reverses it.
      await headers.getByRole('button', { name: 'Sort by Email' }).click();
      await expect(sortBy).toHaveValue('email');
      await expect(headers.getByRole('button', { name: 'Email, sorted A to Z' })).toBeVisible();
      // By email, people are listed under their address's domain.
      await expect(group('e2e-sort-a.test')).toContainText('E2E Sort Two');
      await expect(group('e2e-sort-b.test')).toContainText('E2E Sort One');
      await headers.getByRole('button', { name: 'Email, sorted A to Z' }).click();
      await expect(page.getByRole('button', { name: 'Sorted Z to A, reverse' })).toBeVisible();

      // The toolbar offers columns that aren't shown, as the phone's menu does.
      await sortBy.selectOption('birthday');
      await expect(group('March')).toContainText('E2E Sort One');
      await expect(group('November')).toContainText('E2E Sort Two');
      await expect(page.getByRole('button', { name: 'Sorted Dec to Jan, reverse' })).toBeVisible();

      // Name goes back to a name sort, from the start.
      await headers.getByRole('button', { name: 'Sort by Name' }).click();
      await expect(sortBy).toHaveValue('last');
      await expect(page.getByRole('button', { name: 'Sorted A to Z, reverse' })).toBeVisible();
    } finally {
      // Settings are per user and shared by every spec: put them back.
      await sortBy.selectOption('last');
      const dir = page.getByRole('button', { name: 'Sorted Z to A, reverse' });
      if (await dir.isVisible()) await dir.click();
      const contacts = (await (
        await page.request.get(`/api/addressbooks/${bookId}/contacts`)
      ).json()) as { id: string; etag: string; data: { uid: string } }[];
      for (const c of contacts.filter((x) => x.data.uid.startsWith('e2e-sort-'))) {
        await page.request.delete(
          `/api/addressbooks/${bookId}/contacts/${c.id}?etag=${encodeURIComponent(c.etag)}`,
        );
      }
    }
  });

  test('header dividers resize columns, remember it, and reset', async ({ page }) => {
    const headers = page.locator('[data-column-headers]');
    await expect(headers).toBeVisible();
    const name = headers.getByText('Name', { exact: true });
    const email = headers.getByText('Email', { exact: true });
    const handle = page.getByRole('separator', { name: 'Resize Name' });
    const emailX = async () => (await email.boundingBox())!.x;
    const before = await emailX();

    // Drag the divider after Name to make the name column 200px wide: the
    // columns move in, and the spare room goes after the last one instead.
    const grip = (await handle.boundingBox())!;
    const y = grip.y + grip.height / 2;
    await page.mouse.move(grip.x + grip.width / 2, y);
    await page.mouse.down();
    await page.mouse.move((await name.boundingBox())!.x + 200 + grip.width / 2, y, { steps: 5 });
    await page.mouse.up();
    await expect(handle).toHaveAttribute('aria-valuenow', '200');
    const narrowed = await emailX();
    expect(narrowed).toBeLessThan(before);

    // Kept on this device.
    await page.reload();
    await expect(handle).toHaveAttribute('aria-valuenow', '200');
    expect(Math.abs((await emailX()) - narrowed)).toBeLessThan(2);

    // The arrow keys resize too; a double-click puts the default back.
    await handle.focus();
    await page.keyboard.press('ArrowRight');
    await expect(handle).toHaveAttribute('aria-valuenow', '216');
    await handle.dblclick();
    await expect(handle).not.toHaveAttribute('aria-valuenow');
    expect(Math.abs((await emailX()) - before)).toBeLessThan(2);
  });

  test('tags a contact, and filters the list by a tag', async ({ page }) => {
    const NAME = 'E2E Tagged';
    const TAG = 'E2E Club';
    await page.getByRole('button', { name: 'New contact', exact: true }).click();
    await page.getByPlaceholder('First').fill('E2E');
    await page.getByPlaceholder('Last').fill('Tagged');
    const tags = page.getByPlaceholder('Type and press Enter…');
    await tags.fill(TAG);
    await tags.press('Enter');
    await expect(page.getByRole('button', { name: `Remove ${TAG}` })).toBeVisible();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('heading', { name: NAME })).toBeVisible();

    try {
      // A tag in the detail filters the list to it, and the count says so.
      await page.getByTitle(`Show contacts tagged ${TAG}`).click();
      await expect(page.getByText(`· Tagged ${TAG}`)).toBeVisible();
      await expect(page.getByText('1 contact', { exact: true })).toBeVisible();
      await expect(contactRow(page, NAME)).toBeVisible();
      await page.getByRole('button', { name: 'Clear', exact: true }).click();
      await expect(page.getByText(`· Tagged ${TAG}`)).not.toBeVisible();

      // Esc closes the tag filter's panel, not the contact behind it.
      await page.getByRole('button', { name: 'Filter by tag' }).click();
      await expect(page.getByText('(No tags)')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByText('(No tags)')).not.toBeVisible();
      await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
    } finally {
      await page.getByRole('heading', { name: NAME }).waitFor();
      await page.getByRole('button', { name: 'Delete', exact: true }).first().click();
      await page.getByRole('button', { name: 'Delete' }).last().click();
      await expect(contactRow(page, NAME)).not.toBeVisible();
    }
  });

  test('adds other fields, picks their type on the row, and removes one', async ({ page }) => {
    const NAME = 'E2E Other';
    await page.getByRole('button', { name: 'New contact', exact: true }).click();
    await page.getByPlaceholder('First').fill('E2E');
    await page.getByPlaceholder('Last').fill('Other');
    // Like the other sections, Add adds a row, and its type is picked on the row.
    const add = page.getByRole('button', { name: 'Add', exact: true }).last();
    const lastType = page.getByRole('combobox', { name: 'Field type' }).last();
    await add.click();
    await expect(lastType).toHaveValue('gender');
    await page.getByRole('combobox', { name: 'Sex' }).selectOption('Female');
    await page.getByRole('textbox', { name: 'Gender identity' }).fill('she/her');
    await add.click();
    await lastType.selectOption('Related person');
    await page.getByRole('combobox', { name: 'Relation' }).selectOption('spouse');
    await page.getByRole('textbox', { name: 'Related person' }).fill('Alex, Jr.');
    await add.click();
    await lastType.selectOption('Time zone');
    const zone = page.getByRole('combobox', { name: 'Time zone' });
    await zone.fill('paris');
    await zone.press('Enter');
    await expect(zone).toHaveValue('Europe/Paris');
    // Left empty, so it isn't saved.
    await add.click();
    await lastType.selectOption('Role');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('heading', { name: NAME })).toBeVisible();

    const books = (await (await page.request.get('/api/addressbooks')).json()) as { id: string }[];
    const bookId = books[0]!.id;
    const stored = async () => {
      const contacts = (await (
        await page.request.get(`/api/addressbooks/${bookId}/contacts`)
      ).json()) as {
        id: string;
        etag: string;
        data: {
          fullName: string;
          customFields: { property: string; value: string; parameters: Record<string, string> }[];
        };
      }[];
      return contacts.find((c) => c.data.fullName === NAME);
    };
    try {
      await expect(page.getByText('Female · she/her')).toBeVisible();
      await expect(page.getByText('Spouse', { exact: true })).toBeVisible();
      await expect(page.getByText('Alex, Jr.')).toBeVisible();
      await expect(page.getByText('Europe/Paris')).toBeVisible();
      await expect(page.getByText('Role', { exact: true })).not.toBeVisible();

      // Written as vCard wants it: the name escaped and typed as text, the zone
      // as text (a vCard 3.0 TZ is a UTC offset otherwise).
      const fields = (await stored())!.data.customFields;
      const byProp = (p: string) => fields.filter((f) => f.property === p);
      expect(byProp('ROLE')).toHaveLength(0);
      const [related] = byProp('RELATED');
      expect(related?.value).toBe('Alex\\, Jr.');
      expect(related?.parameters).toMatchObject({ VALUE: 'text', TYPE: 'spouse' });
      expect(byProp('TZ')[0]?.parameters).toMatchObject({ VALUE: 'text' });
      expect(byProp('GENDER')[0]?.value).toMatch(/^F\\?;she\/her$/);

      // A card has one GENDER, so only its own row offers it. A new row starts
      // as the first type left, and is dropped on save because it's empty.
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      await add.click();
      await expect(lastType.locator('option', { hasText: 'Gender' })).toHaveCount(0);
      await expect(lastType).toHaveValue('language');
      await expect(
        page
          .getByRole('combobox', { name: 'Field type' })
          .first()
          .locator('option', { hasText: 'Gender' }),
      ).toHaveCount(1);
      const row = page.getByRole('textbox', { name: 'Related person' }).locator('xpath=../..');
      await row.getByRole('button', { name: 'Remove' }).click();
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
      await expect(page.getByText('Alex, Jr.')).not.toBeVisible();
      await expect(page.getByText('Female · she/her')).toBeVisible();
    } finally {
      const c = await stored();
      if (c) {
        await page.request.delete(
          `/api/addressbooks/${bookId}/contacts/${c.id}?etag=${encodeURIComponent(c.etag)}`,
        );
      }
    }
  });

  test('the A–Z rail jumps to a letter', async ({ page }) => {
    // Enough contacts under A and Z, in a short window, that the list scrolls.
    const names = ['Arail', 'Zrail'].flatMap((last) =>
      Array.from({ length: 15 }, (_, i) => [last + String(i + 1).padStart(2, '0'), i] as const),
    );
    const vcf = names
      .map(([last]) =>
        [
          'BEGIN:VCARD',
          'VERSION:3.0',
          `UID:e2e-rail-${last}`,
          `FN:E2E ${last}`,
          `N:${last};E2E;;;`,
          'END:VCARD',
        ].join('\r\n'),
      )
      .join('\r\n');
    const books = (await (await page.request.get('/api/addressbooks')).json()) as { id: string }[];
    const bookId = books[0]!.id;
    const imported = await page.request.post(`/api/addressbooks/${bookId}/import`, {
      data: { vcf },
    });
    expect(imported.ok()).toBeTruthy();

    try {
      await page.setViewportSize({ width: 1280, height: 500 });
      await page.reload();
      const first = contactRow(page, 'E2E Arail01');
      const last = contactRow(page, 'E2E Zrail15');
      await expect(first).toBeVisible();
      await expect(last).not.toBeInViewport();

      await page.getByRole('button', { name: 'Jump to Z' }).click();
      await expect(contactRow(page, 'E2E Zrail01')).toBeInViewport();
      await expect(first).not.toBeInViewport();

      await page.getByRole('button', { name: 'Jump to A' }).click();
      await expect(first).toBeInViewport();
      // An empty letter jumps to the next one in use.
      await page.getByRole('button', { name: 'Jump to X' }).click();
      await expect(contactRow(page, 'E2E Zrail01')).toBeInViewport();
      await expect(first).not.toBeInViewport();
      // From the keyboard: the arrow keys move along the rail and jump.
      await page.getByRole('button', { name: 'Jump to A' }).focus();
      await page.keyboard.press('ArrowDown');
      await expect(page.getByRole('button', { name: 'Jump to B' })).toBeFocused();
    } finally {
      const contacts = (await (
        await page.request.get(`/api/addressbooks/${bookId}/contacts`)
      ).json()) as { id: string; etag: string; data: { uid: string } }[];
      for (const c of contacts.filter((x) => x.data.uid.startsWith('e2e-rail-'))) {
        await page.request.delete(
          `/api/addressbooks/${bookId}/contacts/${c.id}?etag=${encodeURIComponent(c.etag)}`,
        );
      }
    }
  });

  test('search looks in more fields, and shows where it matched', async ({ page }) => {
    const NAME = 'E2E Séarch';
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'UID:e2e-search-1',
      `FN:${NAME}`,
      'N:Séarch;E2E;;;',
      'TEL:+1 (555) 010-4242',
      'ADR;TYPE=HOME:;;1 Quayside;Zanzibarville;;;',
      'END:VCARD',
    ].join('\r\n');
    const books = (await (await page.request.get('/api/addressbooks')).json()) as { id: string }[];
    const bookId = books[0]!.id;
    expect(
      (await page.request.post(`/api/addressbooks/${bookId}/import`, { data: { vcf } })).ok(),
    ).toBeTruthy();
    const search = page.getByPlaceholder('Search contacts…');
    const row = contactRow(page, NAME);

    try {
      await page.reload();
      // The city isn't on the row, so the row says where the match was.
      await search.fill('zanzibar');
      await expect(row).toBeVisible();
      await expect(row).toContainText('Address: 1 Quayside, Zanzibarville');
      await expect(row.locator('mark')).toHaveText('Zanzibar');
      // Digits alone find a number however it's written; accents don't matter.
      await search.fill('5550104242');
      await expect(row).toBeVisible();
      await search.fill('e2e search');
      await expect(row).toBeVisible();

      // Esc in the search box clears it, and leaves an open contact open.
      await openContact(page, NAME);
      await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
      await search.focus();
      await page.keyboard.press('Escape');
      await expect(search).toHaveValue('');
      await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
    } finally {
      const contacts = (await (
        await page.request.get(`/api/addressbooks/${bookId}/contacts`)
      ).json()) as { id: string; etag: string; data: { uid: string } }[];
      for (const c of contacts.filter((x) => x.data.uid === 'e2e-search-1')) {
        await page.request.delete(
          `/api/addressbooks/${bookId}/contacts/${c.id}?etag=${encodeURIComponent(c.etag)}`,
        );
      }
    }
  });

  test('edits a contact whose birthday has no year, keeping or removing it', async ({ page }) => {
    const NAME = 'E2E NoYear';
    // As Apple Contacts writes a birthday without a year.
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'UID:e2e-noyear-1',
      `FN:${NAME}`,
      'N:NoYear;E2E;;;',
      'BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-15',
      'END:VCARD',
    ].join('\r\n');
    const books = (await (await page.request.get('/api/addressbooks')).json()) as { id: string }[];
    const bookId = books[0]!.id;
    expect(
      (await page.request.post(`/api/addressbooks/${bookId}/import`, { data: { vcf } })).ok(),
    ).toBeTruthy();
    const stored = async () =>
      (
        (await (await page.request.get(`/api/addressbooks/${bookId}/contacts`)).json()) as {
          id: string;
          etag: string;
          data: { uid: string; birthday: string | null; title: string };
        }[]
      ).find((c) => c.data.uid === 'e2e-noyear-1');
    try {
      await page.reload();
      await openContact(page, NAME);
      const edit = page.getByRole('button', { name: 'Edit', exact: true });
      // The form shows the date as it reads; the date picker can't hold one without a year.
      await edit.click();
      await expect(page.getByLabel('Birthday', { exact: true })).toHaveText('March 15');
      await page.getByPlaceholder('Job title').fill('Keeper');
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
      await expect.poll(async () => (await stored())?.data.title).toBe('Keeper');
      expect((await stored())!.data.birthday).toBe('--03-15');

      await edit.click();
      await page.getByRole('button', { name: 'Remove birthday' }).click();
      await expect(page.getByLabel('Birthday', { exact: true })).toHaveValue('');
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
      await expect.poll(async () => (await stored())?.data.birthday).toBeNull();
    } finally {
      const c = await stored();
      if (c) {
        await page.request.delete(
          `/api/addressbooks/${bookId}/contacts/${c.id}?etag=${encodeURIComponent(c.etag)}`,
        );
      }
    }
  });

  test('the detail shows the age, copies values, and offers Call and Message', async ({
    page,
    context,
  }) => {
    const NAME = 'E2E Detail';
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'UID:e2e-detail-1',
      `FN:${NAME}`,
      'N:Detail;E2E;;;',
      'TEL;TYPE=HOME:+1 555 010 7777',
      'TEL;TYPE=FAX:+1 555 010 8888',
      'EMAIL:detail@example.com',
      'BDAY:19900310',
      'END:VCARD',
    ].join('\r\n');
    const books = (await (await page.request.get('/api/addressbooks')).json()) as { id: string }[];
    const bookId = books[0]!.id;
    expect(
      (await page.request.post(`/api/addressbooks/${bookId}/import`, { data: { vcf } })).ok(),
    ).toBeTruthy();
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);

    try {
      await page.reload();
      await openContact(page, NAME);
      await expect(page.getByRole('heading', { name: NAME })).toBeVisible();

      // The birthday in the locale's words, with the age and the time until the next one.
      await expect(page.getByText('1990', { exact: false }).first()).toBeVisible();
      await expect(page.getByText(/^(Age \d+ · turns \d+ .+|Turns \d+ today)$/)).toBeVisible();

      // Any number that isn't a fax opens Call and Message; Esc closes only the menu.
      await page.getByRole('button', { name: '+1 555 010 7777' }).click();
      const menu = page.getByRole('menu', { name: '+1 555 010 7777' });
      await expect(menu.getByRole('menuitem', { name: 'Call' })).toHaveAttribute(
        'href',
        'tel:+15550107777',
      );
      await expect(menu.getByRole('menuitem', { name: 'Call' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(menu).not.toBeVisible();
      await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
      await expect(page.getByRole('button', { name: '+1 555 010 8888' })).toHaveCount(0);
      await expect(page.getByText('+1 555 010 8888')).toBeVisible();

      await page.getByRole('button', { name: 'Copy email address' }).click();
      await expect(page.getByText('Copied', { exact: true })).toBeAttached();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('detail@example.com');

      // The birthday opens the next one in the calendar's day view: this year's
      // until 10 March has passed (today included), then next year's.
      const next = await page.evaluate(() => {
        const now = new Date();
        const y = now.getFullYear();
        const past = now.getMonth() > 2 || (now.getMonth() === 2 && now.getDate() > 10);
        return `${past ? y + 1 : y}-03-10`;
      });
      // The calendar's own remembered view isn't replaced by the linked day.
      await page.evaluate(() => localStorage.setItem('calendar.view', 'dayGridMonth'));
      await page.getByRole('link', { name: /1990/ }).click();
      await expect(page).toHaveURL(/\/calendar$/);
      await expect(
        page.locator(`.fc-timeGridDay-view [data-date="${next}"]`).first(),
      ).toBeVisible();
      await page.reload();
      await expect(page.locator('.fc-dayGridMonth-view')).toBeVisible();
    } finally {
      const contacts = (await (
        await page.request.get(`/api/addressbooks/${bookId}/contacts`)
      ).json()) as { id: string; etag: string; data: { uid: string } }[];
      for (const c of contacts.filter((x) => x.data.uid === 'e2e-detail-1')) {
        await page.request.delete(
          `/api/addressbooks/${bookId}/contacts/${c.id}?etag=${encodeURIComponent(c.etag)}`,
        );
      }
    }
  });

  test('a row emails and calls from its cells, or from quick actions', async ({ page }) => {
    const NAME = 'E2E Quick'; // the preferred number is a fax
    const CALLER = 'E2E Caller';
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'UID:e2e-quick-1',
      `FN:${NAME}`,
      'N:Quick;E2E;;;',
      'TEL;TYPE=FAX,PREF:+1 555 010 8888',
      'TEL;TYPE=WORK:+1 555 010 9999',
      'EMAIL:quick@example.com',
      'END:VCARD',
      'BEGIN:VCARD',
      'VERSION:3.0',
      'UID:e2e-quick-2',
      `FN:${CALLER}`,
      'N:Caller;E2E;;;',
      'TEL;TYPE=WORK:+1 555 010 7777',
      'END:VCARD',
    ].join('\r\n');
    const books = (await (await page.request.get('/api/addressbooks')).json()) as { id: string }[];
    const bookId = books[0]!.id;
    expect(
      (await page.request.post(`/api/addressbooks/${bookId}/import`, { data: { vcf } })).ok(),
    ).toBeTruthy();
    const viewport = page.viewportSize()!;

    try {
      await page.reload();
      const row = contactRow(page, NAME);
      const email = page.getByRole('link', { name: `Email ${NAME}` });
      const call = page.getByRole('link', { name: `Call ${NAME}` });
      const emailCell = row.getByRole('link', { name: 'quick@example.com' });
      await expect(row).toBeVisible();
      await expect(call).toBeHidden();

      // Wide enough for the Email and Phone columns: their cells act, and the
      // quick action a column covers stays hidden.
      await row.hover();
      await expect(emailCell).toHaveAttribute('href', 'mailto:quick@example.com');
      await expect(email).toBeHidden();
      // A fax in the Phone column is plain text, so Call stays, with the number it can dial.
      await expect(row.getByRole('button', { name: '+1 555 010 8888' })).toHaveCount(0);
      await expect(call).toBeVisible();
      await expect(call).toHaveAttribute('href', 'tel:+15550109999');

      await contactRow(page, CALLER).getByRole('button', { name: '+1 555 010 7777' }).click();
      const menu = page.getByRole('menu');
      await expect(menu.getByRole('menuitem', { name: 'Call' })).toHaveAttribute(
        'href',
        'tel:+15550107777',
      );
      await expect(menu.getByRole('menuitem', { name: 'Message' })).toHaveAttribute(
        'href',
        'sms:+15550107777',
      );
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      // The cell opened its menu, not the contact.
      await expect(page.getByRole('heading', { name: CALLER })).toHaveCount(0);

      // Too narrow for columns: the quick actions carry both, and Tab from the
      // focused row reaches them.
      await page.setViewportSize({ width: 900, height: viewport.height });
      await page.mouse.move(0, 0);
      await expect(email).toBeHidden();
      await row.focus();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('checkbox', { name: `Select ${NAME}` })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(email).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(call).toBeFocused();
      await page.setViewportSize(viewport);

      // Settings → Contacts turns them off.
      await page.getByTitle('Settings').click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Contacts', exact: true }).click();
      await dialog.getByRole('button', { name: 'Off', exact: true }).click();
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog).not.toBeVisible();
      await row.hover();
      await expect(email).toHaveCount(0);
      await expect(call).toHaveCount(0);
      await expect(emailCell).toHaveCount(0);
    } finally {
      const settings = await page.request.get('/api/settings');
      if (settings.ok()) {
        await page.request.put('/api/settings', {
          data: { ...(await settings.json()), contactQuickActions: 'on', updatedAt: Date.now() },
        });
      }
      const contacts = (await (
        await page.request.get(`/api/addressbooks/${bookId}/contacts`)
      ).json()) as { id: string; etag: string; data: { uid: string } }[];
      for (const c of contacts.filter((x) => x.data.uid.startsWith('e2e-quick-'))) {
        await page.request.delete(
          `/api/addressbooks/${bookId}/contacts/${c.id}?etag=${encodeURIComponent(c.etag)}`,
        );
      }
    }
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
    await openContact(page, EDITED_FULL);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();

    // Confirmation dialog
    await expect(page.getByRole('heading', { name: 'Delete contact' })).toBeVisible();
    await page.getByRole('button', { name: 'Delete', exact: true }).last().click();

    // Contact is gone
    await expect(contactRow(page, EDITED_FULL)).not.toBeVisible();
  });
});
