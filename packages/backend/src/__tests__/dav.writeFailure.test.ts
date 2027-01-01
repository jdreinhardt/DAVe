import { describe, it, expect, vi, beforeEach } from 'vitest';

// A failed write's status depends on the server: the same failure is 404 on one
// and 409 or 412 on another (probed against Baikal and Radicale). lib/dav.ts turns
// it into one that means the same everywhere, asking the server whether the
// collection still exists where the status alone can't tell (#69).

// tsdav binds globalThis.fetch at module-init time, so the stub has to be
// installed before the import of ../lib/dav.js pulls tsdav in.
const { fetchMock } = vi.hoisted(() => {
  const fetchMock = vi.fn();
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  return { fetchMock };
});

import { initDavBase, deleteTask, updateContact } from '../lib/dav.js';
import type { SessionData } from '../services/session.js';
import type { ContactJson } from '@dave/shared';
import { testConfig } from './helpers.js';

const session: SessionData = {
  username: 'alice',
  password: 'pw',
  displayName: 'Alice',
  principalUrl: 'http://dav.test/dav.php/principals/alice',
  calendarHomeUrl: 'http://dav.test/dav.php/cal/alice/',
  addressBookHomeUrl: 'http://dav.test/dav.php/ab/alice/',
};
const COLLECTION = 'http://dav.test/dav.php/cal/alice/tasks/';
const OBJECT = `${COLLECTION}t1.ics`;

/**
 * The write answers `status` with `body`; the collection check (PROPFIND) answers
 * `collection`, or throws when it is null.
 */
function server(status: number, body = '', collection: number | null = 207) {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PROPFIND') {
      if (collection === null) throw new TypeError('fetch failed');
      return new Response(null, { status: collection });
    }
    return new Response(body, { status });
  });
}
const calls = () =>
  fetchMock.mock.calls.map((c) => {
    const init = c[1] as RequestInit;
    return `${init.method} ${c[0]}`;
  });

beforeEach(() => {
  initDavBase(testConfig);
  fetchMock.mockReset();
});

describe('a failed write', () => {
  it.each([
    // [server answer, collection check, expected status]
    ['404 (Baikal: collection gone)', 404, 404, 404],
    ['409 (Radicale: collection gone)', 409, 404, 404],
    ['412 (Baikal: If-Match in a collection gone)', 412, 404, 404],
    ['410', 410, 410, 404],
    ['404 (Radicale: object deleted elsewhere)', 404, 207, 412],
    ['412 (object changed elsewhere)', 412, 207, 412],
    ['409 without a precondition', 409, 207, 412],
  ] as const)('%s, collection check %i: answers %i', async (_, status, collection, expected) => {
    server(status, '', collection);
    await expect(deleteTask(session, OBJECT, '"e"')).rejects.toMatchObject({
      statusCode: expected,
    });
    // The check asks about the collection holding the object, and only it.
    expect(calls()).toEqual([`DELETE ${OBJECT}`, `PROPFIND ${COLLECTION}`]);
    const propfind = fetchMock.mock.calls[1]![1] as RequestInit;
    expect(new Headers(propfind.headers).get('depth')).toBe('0');
  });

  it.each([
    ['CalDAV, 409 (Radicale)', 409, '<C:no-uid-conflict xmlns:C="urn:ietf:params:xml:ns:caldav"/>'],
    ['CalDAV, 403', 403, '<C:no-uid-conflict xmlns:C="urn:ietf:params:xml:ns:caldav"/>'],
    ['CardDAV, 403', 403, '<CR:no-uid-conflict xmlns:CR="urn:ietf:params:xml:ns:carddav"/>'],
  ] as const)('a UID conflict (%s) is a 409, without a check', async (_, status, precondition) => {
    server(status, `<?xml version="1.0"?><D:error xmlns:D="DAV:">${precondition}</D:error>`);
    await expect(deleteTask(session, OBJECT, '"e"')).rejects.toMatchObject({ statusCode: 409 });
    expect(calls()).toEqual([`DELETE ${OBJECT}`]);
  });

  it.each([401, 403, 400, 502, 507])('a %i passes through, without a check', async (status) => {
    server(status);
    await expect(deleteTask(session, OBJECT, '"e"')).rejects.toMatchObject({ statusCode: status });
    expect(calls()).toEqual([`DELETE ${OBJECT}`]);
  });

  it('assumes the collection is there when the check fails', async () => {
    // A conflict tells the user to reload, which shows them either way.
    server(404, '', null);
    await expect(deleteTask(session, OBJECT, '"e"')).rejects.toMatchObject({ statusCode: 412 });
  });

  it("keeps the server's own status in the message, for the log", async () => {
    server(409, '', 404);
    await expect(deleteTask(session, OBJECT, '"e"')).rejects.toMatchObject({
      message: 'DELETE failed: 409',
      statusCode: 404,
    });
  });

  it('applies to contacts too, with the address book as the collection', async () => {
    server(409, 'Conflict in the request.', 404);
    // A contact save reads the stored copy first; here it's the PUT that fails.
    const serve = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      (init?.method ?? 'GET') === 'GET'
        ? new Response('BEGIN:VCARD\r\nVERSION:3.0\r\nUID:c1\r\nFN:C\r\nEND:VCARD\r\n')
        : serve(url, init),
    );
    const contact: ContactJson = {
      uid: 'c1',
      version: '3.0',
      name: { prefix: '', given: 'C', middle: '', family: '', suffix: '' },
      fullName: 'C',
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
      customFields: [], categories: [],
    };
    await expect(
      updateContact(session, 'friends', 'c1', contact, '"e"', testConfig),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(calls().slice(1)).toEqual([
      'PUT http://dav.test/dav.php/ab/alice/friends/c1.vcf',
      'PROPFIND http://dav.test/dav.php/ab/alice/friends/',
    ]);
  });
});
