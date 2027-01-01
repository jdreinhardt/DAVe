import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildIntegrationApp, loginAndGetCookie } from './setup.js';
import type { Contact } from '@dave/shared';

let app: FastifyInstance;
let cookie: string;
let addressBookId: string;

beforeAll(async () => {
  app = await buildIntegrationApp();
  cookie = await loginAndGetCookie(app);

  // Find the seeded address book
  const abRes = await app.inject({ method: 'GET', url: '/api/addressbooks', headers: { cookie } });
  const books = abRes.json() as Array<{ id: string }>;
  if (!books.length) throw new Error('No address books found — is the DAV server seeded?');
  addressBookId = books[0]!.id;
});

afterAll(async () => {
  await app.close();
});

function minimalContact(uid: string, given: string) {
  return {
    uid,
    version: '4.0',
    name: { prefix: '', given, middle: '', family: 'Test', suffix: '' },
    fullName: `${given} Test`,
    nickname: '', organization: '', title: '',
    phones: [], emails: [], addresses: [], urls: [],
    birthday: null, anniversary: null, note: '', photo: null, customFields: [], categories: [],
  };
}

describe('contacts CRUD', () => {
  it('GET /api/addressbooks/:id/contacts returns an array', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/addressbooks/${addressBookId}/contacts`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json())).toBe(true);
  });

  it('full ETag lifecycle: create → update (correct etag) → stale etag 412 → delete', async () => {
    const uid = `integration-${Date.now()}`;

    // Create
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/addressbooks/${addressBookId}/contacts`,
      headers: { cookie },
      payload: { data: minimalContact(uid, 'Integration') },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as Contact;
    expect(created.etag).toBeTruthy();
    const contactId = created.id;
    const etag1 = created.etag;

    // Update with correct etag
    const updateRes = await app.inject({
      method: 'PUT',
      url: `/api/addressbooks/${addressBookId}/contacts/${contactId}`,
      headers: { cookie },
      payload: {
        data: { ...minimalContact(uid, 'Updated'), uid },
        etag: etag1,
      },
    });
    expect(updateRes.statusCode).toBe(200);
    const updated = updateRes.json() as Contact;
    const etag2 = updated.etag;
    expect(etag2).toBeTruthy();

    // Update with stale etag → 412
    const staleRes = await app.inject({
      method: 'PUT',
      url: `/api/addressbooks/${addressBookId}/contacts/${contactId}`,
      headers: { cookie },
      payload: {
        data: minimalContact(uid, 'Stale'),
        etag: etag1, // deliberately old
      },
    });
    expect(staleRes.statusCode).toBe(412);

    // Delete with current etag
    const deleteRes = await app.inject({
      method: 'DELETE',
      url: `/api/addressbooks/${addressBookId}/contacts/${contactId}?etag=${encodeURIComponent(etag2)}`,
      headers: { cookie },
    });
    expect(deleteRes.statusCode).toBe(204);

    // Verify it's gone
    const listRes = await app.inject({
      method: 'GET',
      url: `/api/addressbooks/${addressBookId}/contacts`,
      headers: { cookie },
    });
    const contacts = listRes.json() as Contact[];
    expect(contacts.find((c) => c.id === contactId)).toBeUndefined();
  });

  it('import: POST /api/addressbooks/:id/import returns imported count', async () => {
    const vcf = [
      'BEGIN:VCARD', 'VERSION:4.0', 'FN:Import One', `UID:import-one-${Date.now()}`, 'END:VCARD',
      'BEGIN:VCARD', 'VERSION:4.0', 'FN:Import Two', `UID:import-two-${Date.now()}`, 'END:VCARD',
    ].join('\r\n');

    const res = await app.inject({
      method: 'POST',
      url: `/api/addressbooks/${addressBookId}/import`,
      headers: { cookie },
      payload: { vcf },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().imported).toBe(2);
    expect(res.json().failed).toBe(0);
  });

  it('export: GET /api/addressbooks/:id/export returns text/vcard', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/addressbooks/${addressBookId}/export`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/vcard');
  });
});

// A save edits the stored vCard in place, and a move carries the stored vCard to
// the other address book: what ContactJson doesn't model must survive both.
describe('contact round-trip fidelity', () => {
  const exportRaw = async (bookId: string, id: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/addressbooks/${bookId}/export?ids=${encodeURIComponent(id)}`,
      headers: { cookie },
    });
    return res.body.replace(/\r\n[ \t]/g, '');
  };
  // Property names are case-insensitive (RFC 6350 §3.3); a server may store them in
  // upper case.
  const LABEL = /^item1\.X-ABLabel:_\$!<Mobile>!\$_\r?$/im;
  const listed = async (bookId: string, uid: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/addressbooks/${bookId}/contacts`,
      headers: { cookie },
    });
    return (res.json() as Contact[]).find((c) => c.data.uid === uid);
  };

  it('keeps unmodeled properties through an edit and a move', async () => {
    const uid = `fidelity-${Date.now()}`;
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `UID:${uid}`,
      'FN:Fidelity Test',
      'N:Test;Fidelity;;;',
      'CATEGORIES:Friends,Climbing',
      'item1.TEL;TYPE=CELL:+15550100',
      'item1.X-ABLabel:_$!<Mobile>!$_',
      'END:VCARD',
    ].join('\r\n');
    const importRes = await app.inject({
      method: 'POST',
      url: `/api/addressbooks/${addressBookId}/import`,
      headers: { cookie },
      payload: { vcf },
    });
    expect(importRes.json().imported).toBe(1);

    const contact = (await listed(addressBookId, uid))!;
    expect(contact).toBeDefined();
    expect(contact.data.phones[0]!.key).toBeTruthy();

    // Edit the phone and the title.
    const phones = [{ ...contact.data.phones[0]!, value: '+15550111' }];
    const updateRes = await app.inject({
      method: 'PUT',
      url: `/api/addressbooks/${addressBookId}/contacts/${contact.id}`,
      headers: { cookie },
      payload: { data: { ...contact.data, title: 'Tester', phones }, etag: contact.etag },
    });
    expect(updateRes.statusCode).toBe(200);
    const updated = updateRes.json() as Contact;
    let raw = await exportRaw(addressBookId, contact.id);
    expect(raw).toContain('CATEGORIES:Friends,Climbing');
    expect(raw).toMatch(/^item1\.TEL;TYPE=CELL:\+15550111\r?$/im);
    expect(raw).toMatch(LABEL);
    expect(raw).toContain('TITLE:Tester');

    // Move it to a new address book.
    const bookName = `Fidelity AB ${Date.now()}`;
    const bookRes = await app.inject({
      method: 'POST',
      url: '/api/addressbooks',
      headers: { cookie },
      payload: { displayName: bookName },
    });
    const target = (bookRes.json() as Array<{ id: string; displayName: string }>).find(
      (b) => b.displayName === bookName,
    )!;
    try {
      // A stale ETag is refused before anything is written.
      const stale = await app.inject({
        method: 'PUT',
        url: `/api/addressbooks/${addressBookId}/contacts/${contact.id}`,
        headers: { cookie },
        payload: { data: updated.data, etag: contact.etag, addressBookId: target.id },
      });
      expect(stale.statusCode).toBe(412);
      expect(await listed(target.id, uid)).toBeUndefined();

      const moveRes = await app.inject({
        method: 'PUT',
        url: `/api/addressbooks/${addressBookId}/contacts/${contact.id}`,
        headers: { cookie },
        payload: { data: updated.data, etag: updated.etag, addressBookId: target.id },
      });
      expect(moveRes.statusCode).toBe(200);
      expect((moveRes.json() as Contact).addressBookId).toBe(target.id);

      expect(await listed(addressBookId, uid)).toBeUndefined();
      const moved = (await listed(target.id, uid))!;
      expect(moved).toBeDefined();
      raw = await exportRaw(target.id, moved.id);
      expect(raw).toContain('CATEGORIES:Friends,Climbing');
      expect(raw).toMatch(LABEL);
    } finally {
      await app.inject({
        method: 'DELETE',
        url: `/api/addressbooks/${target.id}`,
        headers: { cookie },
      });
    }
  });

  it('edits tags in place: only the line that changed is rewritten', async () => {
    const uid = `tags-${Date.now()}`;
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `UID:${uid}`,
      'FN:Tag Test',
      'N:Test;Tag;;;',
      'CATEGORIES:Friends,Climbing',
      // Two lines, ungrouped: Radicale (vobject) refuses a grouped CATEGORIES.
      'CATEGORIES:Work',
      'X-KEPT:yes',
      'END:VCARD',
    ].join('\r\n');
    const importRes = await app.inject({
      method: 'POST',
      url: `/api/addressbooks/${addressBookId}/import`,
      headers: { cookie },
      payload: { vcf },
    });
    expect(importRes.json().imported).toBe(1);
    const contact = (await listed(addressBookId, uid))!;
    try {
      expect(contact.data.categories).toEqual(['Friends', 'Climbing', 'Work']);

      const res = await app.inject({
        method: 'PUT',
        url: `/api/addressbooks/${addressBookId}/contacts/${contact.id}`,
        headers: { cookie },
        payload: {
          data: { ...contact.data, categories: ['Friends', 'Work', 'Family'] },
          etag: contact.etag,
        },
      });
      expect(res.statusCode).toBe(200);
      expect((res.json() as Contact).data.categories).toEqual(['Friends', 'Family', 'Work']);

      const raw = await exportRaw(addressBookId, contact.id);
      expect(raw).toMatch(/^CATEGORIES:Friends,Family\r?$/im);
      expect(raw).toMatch(/^CATEGORIES:Work\r?$/im);
      expect(raw).toMatch(/^X-KEPT:yes\r?$/im);
    } finally {
      const now = await listed(addressBookId, uid);
      if (now) {
        await app.inject({
          method: 'DELETE',
          url: `/api/addressbooks/${addressBookId}/contacts/${now.id}?etag=${encodeURIComponent(now.etag)}`,
          headers: { cookie },
        });
      }
    }
  });
  it('creates and edits other fields (GENDER, IMPP, RELATED, …) on a vCard 3.0 card', async () => {
    const uid = `other-${Date.now()}`;
    const field = (property: string, value: string, parameters: Record<string, string> = {}) => ({
      property,
      value,
      parameters,
    });
    // A new contact as the form sends one: vCard 3.0, with the 4.0 properties too.
    const created = await app.inject({
      method: 'POST',
      url: `/api/addressbooks/${addressBookId}/contacts`,
      headers: { cookie },
      payload: {
        data: {
          uid,
          version: '3.0',
          name: { prefix: '', given: 'Other', middle: '', family: 'Fields', suffix: '' },
          fullName: 'Other Fields',
          nickname: '',
          organization: '',
          title: '',
          phones: [],
          emails: [],
          addresses: [],
          urls: [],
          birthday: null,
          anniversary: null,
          note: '',
          photo: null,
          categories: [],
          customFields: [
            field('GENDER', 'F;she/her'),
            field('TZ', 'Europe/London', { VALUE: 'text' }),
            field('RELATED', 'Alex Fields', { TYPE: 'spouse', VALUE: 'text' }),
            field('IMPP', 'xmpp:other@example.org'),
          ],
        },
      },
    });
    expect(created.statusCode).toBe(201);
    const contact = (await listed(addressBookId, uid))!;
    try {
      const props = contact.data.customFields.map((f) => f.property);
      expect(props).toEqual(expect.arrayContaining(['GENDER', 'TZ', 'RELATED', 'IMPP']));

      const customFields = [
        ...contact.data.customFields
          .filter((f) => f.property !== 'RELATED')
          .map((f) => (f.property === 'GENDER' ? { ...f, value: 'O;they/them' } : f)),
        field('ROLE', 'Lead\\, bridges'),
        field('EXPERTISE', 'Bridges', { LEVEL: 'expert' }),
      ];
      const res = await app.inject({
        method: 'PUT',
        url: `/api/addressbooks/${addressBookId}/contacts/${contact.id}`,
        headers: { cookie },
        payload: { data: { ...contact.data, customFields }, etag: contact.etag },
      });
      expect(res.statusCode).toBe(200);

      const raw = await exportRaw(addressBookId, contact.id);
      // GENDER isn't a vCard 3.0 property, so a server may store it as plain text
      // with the component separator escaped (Radicale: "O\\;they/them").
      expect(raw).toMatch(/^GENDER:O\\?;they\/them\r?$/im);
      expect(raw).toMatch(/^TZ;VALUE=text:Europe\/London\r?$/im);
      expect(raw).toMatch(/^IMPP:xmpp:other@example\.org\r?$/im);
      expect(raw).toMatch(/^ROLE:Lead\\, bridges\r?$/im);
      expect(raw).toMatch(/^EXPERTISE;LEVEL=expert:Bridges\r?$/im);
      expect(raw).not.toMatch(/RELATED/i);
    } finally {
      const now = await listed(addressBookId, uid);
      if (now) {
        await app.inject({
          method: 'DELETE',
          url: `/api/addressbooks/${addressBookId}/contacts/${now.id}?etag=${encodeURIComponent(now.etag)}`,
          headers: { cookie },
        });
      }
    }
  });
});
