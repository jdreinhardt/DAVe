import { describe, it, expect, vi, beforeEach } from 'vitest';

// tsdav binds globalThis.fetch at module-init time, so the stub has to be
// installed before the import of ../lib/dav.js pulls tsdav in.
const { fetchMock } = vi.hoisted(() => {
  const fetchMock = vi.fn();
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  return { fetchMock };
});

import { initDavBase, deleteContact, discoverWithRemoteUser } from '../lib/dav.js';
import type { SessionData } from '../services/session.js';
import { testConfig } from './helpers.js';

const base: SessionData = {
  username: 'alice',
  password: 'pw',
  displayName: 'Alice',
  principalUrl: 'http://dav.test/dav.php/principals/alice',
  calendarHomeUrl: 'http://dav.test/dav.php/cal/alice/',
  addressBookHomeUrl: 'http://dav.test/dav.php/ab/alice/',
};

function sentHeaders(call = 0): Headers {
  const init = fetchMock.mock.calls[call]?.[1] as RequestInit | undefined;
  return new Headers(init?.headers);
}

beforeEach(() => {
  initDavBase(testConfig);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
});

describe('DAV request authentication', () => {
  it('sends Basic auth for password sessions, including pre-OIDC ones without authMode', async () => {
    await deleteContact(base, 'contacts', 'c1', '"e"', testConfig);
    const headers = sentHeaders();
    expect(headers.get('authorization')).toMatch(/^Basic /);
    expect(headers.has('x-remote-user')).toBe(false);
  });

  it('sends only the remote-user header for OIDC sessions', async () => {
    // The header-trusting DAV server must see exactly one identity, and no
    // password (there is none) may leak through as an empty Basic credential.
    await deleteContact(
      { ...base, password: '', authMode: 'remote-user' },
      'contacts',
      'c1',
      '"e"',
      testConfig,
    );
    const headers = sentHeaders();
    expect(headers.get('x-remote-user')).toBe('alice');
    expect(headers.has('authorization')).toBe(false);
  });

  it('uses the configured header name', async () => {
    initDavBase({ ...testConfig, DAV_REMOTE_USER_HEADER: 'X-Forwarded-User' });
    await deleteContact(
      { ...base, password: '', authMode: 'remote-user' },
      'contacts',
      'c1',
      '"e"',
      testConfig,
    );
    const headers = sentHeaders();
    expect(headers.get('x-forwarded-user')).toBe('alice');
    expect(headers.has('x-remote-user')).toBe(false);
  });

  describe('shared secret', () => {
    const SECRET = 's'.repeat(40);
    const withSecret = { ...testConfig, DAV_REMOTE_USER_SECRET: SECRET };

    it('is sent with remote-user requests when configured', async () => {
      initDavBase(withSecret);
      await deleteContact(
        { ...base, password: '', authMode: 'remote-user' },
        'contacts',
        'c1',
        '"e"',
        withSecret,
      );
      const headers = sentHeaders();
      expect(headers.get('x-dave-proxy-secret')).toBe(SECRET);
      expect(headers.get('x-remote-user')).toBe('alice');
    });

    it('uses the configured secret header name', async () => {
      const cfg = { ...withSecret, DAV_REMOTE_USER_SECRET_HEADER: 'X-Proxy-Auth' };
      initDavBase(cfg);
      await deleteContact({ ...base, password: '', authMode: 'remote-user' }, 'contacts', 'c1', '"e"', cfg);
      const headers = sentHeaders();
      expect(headers.get('x-proxy-auth')).toBe(SECRET);
      expect(headers.has('x-dave-proxy-secret')).toBe(false);
    });

    it('is never sent with password sessions', async () => {
      // The secret belongs to the header-trusting deployment; a Basic-auth server
      // has no use for it and should never receive it.
      initDavBase(withSecret);
      await deleteContact(base, 'contacts', 'c1', '"e"', withSecret);
      const headers = sentHeaders();
      expect(headers.get('authorization')).toMatch(/^Basic /);
      expect(headers.has('x-dave-proxy-secret')).toBe(false);
    });

    it('is absent when not configured', async () => {
      await deleteContact({ ...base, password: '', authMode: 'remote-user' }, 'contacts', 'c1', '"e"', testConfig);
      expect(sentHeaders().has('x-dave-proxy-secret')).toBe(false);
    });

    it('accompanies discovery requests too', async () => {
      // The OIDC callback's discovery is the first request a locked-down proxy
      // sees; without the secret there, sign-in itself would fail.
      initDavBase(withSecret);
      fetchMock.mockRejectedValue(new Error('stop after first request'));
      await expect(discoverWithRemoteUser('alice', withSecret)).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalled();
      for (let i = 0; i < fetchMock.mock.calls.length; i++) {
        expect(sentHeaders(i).get('x-dave-proxy-secret')).toBe(SECRET);
      }
    });
  });

  it('asks for uncompressed responses in both auth modes', async () => {
    // undici asserts (`assert(!this.paused)`) while inflating a large gzip
    // REPORT body, which kills the process on a big address book. The header
    // has to ride along with the auth headers because tsdav builds its own
    // requests from them.
    await deleteContact(base, 'contacts', 'c1', '"e"', testConfig);
    await deleteContact(
      { ...base, password: '', authMode: 'remote-user' },
      'contacts',
      'c1',
      '"e"',
      testConfig,
    );
    expect(sentHeaders(0).get('accept-encoding')).toBe('identity');
    expect(sentHeaders(1).get('accept-encoding')).toBe('identity');
  });

  it('asks for uncompressed responses during discovery', async () => {
    fetchMock.mockRejectedValue(new Error('stop after first request'));
    await expect(discoverWithRemoteUser('alice', testConfig)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalled();
    for (let i = 0; i < fetchMock.mock.calls.length; i++) {
      expect(sentHeaders(i).get('accept-encoding')).toBe('identity');
    }
  });

  it('authenticates discovery with the remote-user header', async () => {
    fetchMock.mockRejectedValue(new Error('stop after first request'));
    await expect(discoverWithRemoteUser('alice', testConfig)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalled();
    for (let i = 0; i < fetchMock.mock.calls.length; i++) {
      const headers = sentHeaders(i);
      expect(headers.get('x-remote-user')).toBe('alice');
      expect(headers.has('authorization')).toBe(false);
    }
  });
});
