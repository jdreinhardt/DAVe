import { describe, it, expect, vi, beforeEach } from 'vitest';

// Contact saves edit the stored vCard in place, so they read it first. A move is
// two writes CardDAV can't make atomic: the new copy goes first, so a failure
// leaves at worst a duplicate, never a loss (see createThen).

// tsdav binds globalThis.fetch at module-init time, so the stub has to be
// installed before the import of ../lib/dav.js pulls tsdav in.
const { fetchMock } = vi.hoisted(() => {
  const fetchMock = vi.fn();
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  return { fetchMock };
});

import { initDavBase, createContact, updateContact, moveContact } from '../lib/dav.js';
import { parseVCard } from '../lib/vcard.js';
import type { SessionData } from '../services/session.js';
import { testConfig } from './helpers.js';

const session: SessionData = {
  username: 'alice',
  password: 'pw',
  displayName: 'Alice',
  principalUrl: 'http://dav.test/dav.php/principals/alice',
  calendarHomeUrl: 'http://dav.test/dav.php/cal/alice/',
  addressBookHomeUrl: 'http://dav.test/dav.php/ab/alice/',
};

const OLD_URL = 'http://dav.test/dav.php/ab/alice/personal/c1.vcf';
const NEW_URL = 'http://dav.test/dav.php/ab/alice/work/c1.vcf';

const STORED = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'UID:c1',
  'FN:Ada Lovelace',
  'N:Lovelace;Ada;;;',
  'CATEGORIES:Friends',
  'item1.TEL;type=CELL:+15550100',
  'item1.X-ABLabel:_$!<Mobile>!$_',
  'END:VCARD',
].join('\r\n');

const data = parseVCard(STORED);

/**
 * A DAV server holding STORED at OLD_URL with ETag `stored` (as sent on GET:
 * `getEtag`, null for none). It honours If-Match and If-None-Match like a real one.
 */
function server(stored: string, getEtag: string | null = stored) {
  // The ETag each object answers a GET with: the original's as given, a written
  // one's its own.
  const objects = new Map<string, { etag: string; body: string; getEtag?: string | null }>([
    [OLD_URL, { etag: stored, body: STORED, getEtag }],
  ]);
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    const current = objects.get(url);
    if (method === 'PROPFIND') return new Response(null, { status: 207 });
    if (method === 'GET') {
      return current
        ? new Response(current.body, {
            status: 200,
            headers:
              current.getEtag === undefined
                ? { ETag: current.etag }
                : current.getEtag
                  ? { ETag: current.getEtag }
                  : {},
          })
        : new Response(null, { status: 404 });
    }
    const ifMatch = h.get('if-match');
    if (ifMatch !== null && ifMatch !== current?.etag) return new Response(null, { status: 412 });
    if (h.get('if-none-match') === '*' && current) return new Response(null, { status: 412 });
    if (method === 'DELETE') {
      objects.delete(url);
      return new Response(null, { status: 204 });
    }
    objects.set(url, { etag: '"v2"', body: String(init?.body) });
    return new Response(null, { status: 201, headers: { ETag: '"v2"' } });
  });
  return objects;
}

const writes = () =>
  fetchMock.mock.calls
    .filter(
      (c) => !['GET', 'PROPFIND'].includes((c[1] as RequestInit | undefined)?.method ?? 'GET'),
    )
    .map((c) => {
      const init = c[1] as RequestInit;
      return `${init.method} ${c[0]} ${new Headers(init.headers).get('if-match') ?? ''}`.trim();
    });

beforeEach(() => {
  initDavBase(testConfig);
  fetchMock.mockReset();
});

describe('contact saves', () => {
  it('edit the stored vCard, keeping what ContactJson does not model', async () => {
    const objects = server('"cur"');
    const result = await updateContact(
      session,
      'personal',
      'c1',
      { ...data, title: 'Countess' },
      '"cur"',
      testConfig,
    );
    const body = objects.get(OLD_URL)!.body;
    expect(body).toContain('CATEGORIES:Friends');
    expect(body).toContain('item1.X-ABLabel:_$!<Mobile>!$_');
    expect(body).toContain('TITLE:Countess');
    // Keys come from what was stored, so the next save finds its lines.
    expect(result.data.phones[0]!.key).toBe(parseVCard(body).phones[0]!.key);
  });

  it('read back what the server stored, so a second save finds its lines', async () => {
    // A server that rewrites a card as it stores it (as Radicale re-serializes
    // every one) and leaves the ETag off such a PUT.
    const objects = server('"cur"');
    const serve = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return serve(url, init);
      await serve(url, init);
      const o = objects.get(url)!;
      o.body = o.body.replace(/;type=/g, ';TYPE=');
      return new Response(null, { status: 204 });
    });
    const first = await updateContact(
      session,
      'personal',
      'c1',
      { ...data, title: 'Countess' },
      '"cur"',
      testConfig,
    );
    expect(first.etag).toBe('"v2"');
    const phone = { ...first.data.phones[0]!, value: '+15550111' };
    await updateContact(
      session,
      'personal',
      'c1',
      { ...first.data, phones: [phone] },
      first.etag,
      testConfig,
    );
    // The edited number keeps its line's group, so its Apple label stays.
    const body = objects.get(OLD_URL)!.body;
    expect(body).toContain('item1.TEL;TYPE=CELL:+15550111');
    expect(body).toContain('item1.X-ABLabel:_$!<Mobile>!$_');
  });

  it("write with the client's ETag, so a copy changed since it loaded is refused", async () => {
    server('"newer"');
    await expect(
      updateContact(session, 'personal', 'c1', data, '"old"', testConfig),
    ).rejects.toMatchObject({ statusCode: 412 });
    expect(writes()).toEqual([`PUT ${OLD_URL} "old"`]);
  });

  it.each([404, 410])(
    'answer 412 when the contact was deleted elsewhere (GET %i)',
    async (status) => {
      fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
        init?.method === 'PROPFIND'
          ? new Response(null, { status: 207 })
          : new Response(null, { status }),
      );
      await expect(
        updateContact(session, 'personal', 'c1', data, '"cur"', testConfig),
      ).rejects.toMatchObject({ statusCode: 412 });
      expect(writes()).toEqual([]);
    },
  );

  it('an import writes the card it was given, not one rebuilt from ContactJson', async () => {
    const objects = server('"cur"');
    const block = STORED.replace('UID:c1\r\n', '').replace(/c1/g, 'x');
    const parsed = { ...parseVCard(block), uid: 'imported-1' };
    await createContact(session, 'personal', parsed, testConfig, block);
    const body = objects.get('http://dav.test/dav.php/ab/alice/personal/imported-1.vcf')!.body;
    expect(body).toContain('UID:imported-1');
    expect(body).toContain('CATEGORIES:Friends');
    expect(body).toContain('item1.X-ABLabel:_$!<Mobile>!$_');
  });
});

describe('moving a contact to another address book', () => {
  it('creates the edited stored copy there, then deletes the original', async () => {
    const objects = server('"cur"');
    const result = await moveContact(
      session,
      'personal',
      'c1',
      { ...data, nickname: 'Ada' },
      '"cur"',
      'work',
      testConfig,
    );
    expect(writes()).toEqual([`PUT ${NEW_URL}`, `DELETE ${OLD_URL} "cur"`]);
    const put = fetchMock.mock.calls.find((c) => (c[1] as RequestInit).method === 'PUT')!;
    const headers = new Headers((put[1] as RequestInit).headers);
    expect(headers.get('if-none-match')).toBe('*');
    expect(headers.get('content-type')).toMatch(/^text\/vcard/);
    const body = objects.get(NEW_URL)!.body;
    expect(body).toContain('CATEGORIES:Friends');
    expect(body).toContain('NICKNAME:Ada');
    expect([...objects.keys()]).toEqual([NEW_URL]);
    expect(result).toMatchObject({ addressBookId: 'work', url: NEW_URL, etag: '"v2"' });
  });

  it('refuses a stale copy before writing anything', async () => {
    server('"newer"');
    await expect(
      moveContact(session, 'personal', 'c1', data, '"old"', 'work', testConfig),
    ).rejects.toMatchObject({ statusCode: 412 });
    expect(writes()).toEqual([]);
  });

  it('a weak ETag on the GET still matches the strong one the client listed', async () => {
    server('"cur"', 'W/"cur"');
    await moveContact(session, 'personal', 'c1', data, '"cur"', 'work', testConfig);
    expect(writes()).toEqual([`PUT ${NEW_URL}`, `DELETE ${OLD_URL} "cur"`]);
  });

  it('a change that lands mid-move takes the new copy back out', async () => {
    // No ETag on GET, so only the DELETE can see the change; on a 412 the new copy goes.
    const objects = server('"newer"', null);
    await expect(
      moveContact(session, 'personal', 'c1', data, '"old"', 'work', testConfig),
    ).rejects.toMatchObject({ statusCode: 412 });
    expect(writes()).toEqual([
      `PUT ${NEW_URL}`,
      `DELETE ${OLD_URL} "old"`,
      `DELETE ${NEW_URL} "v2"`,
    ]);
    expect([...objects.keys()]).toEqual([OLD_URL]);
  });

  it('an address book that refuses to give the contact up keeps it only there', async () => {
    const objects = server('"cur"');
    const serve = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      init?.method === 'DELETE' && url === OLD_URL
        ? new Response(null, { status: 403 })
        : serve(url, init),
    );
    await expect(
      moveContact(session, 'personal', 'c1', data, '"cur"', 'work', testConfig),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect([...objects.keys()]).toEqual([OLD_URL]);
  });

  it('keeps the new copy when the old one may already be gone', async () => {
    // A failed DELETE other than a 4xx may still have deleted the old copy server-side;
    // removing the new one then could lose the contact entirely.
    const objects = server('"cur"');
    const serve = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      init?.method === 'DELETE' ? new Response(null, { status: 502 }) : serve(url, init),
    );
    await expect(
      moveContact(session, 'personal', 'c1', data, '"cur"', 'work', testConfig),
    ).rejects.toMatchObject({ statusCode: 502 });
    expect(writes()).toEqual([`PUT ${NEW_URL}`, `DELETE ${OLD_URL} "cur"`]);
    expect(objects.has(NEW_URL)).toBe(true);
  });
});
