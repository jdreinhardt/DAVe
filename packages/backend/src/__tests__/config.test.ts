import { describe, it, expect, vi, afterEach } from 'vitest';
import { isOidcEnabled, loadConfig } from '../config.js';

const BASE_ENV = {
  SESSION_SECRET: 'a-secret-that-is-at-least-32-chars!!',
  DATA_DIR: '/tmp/dave-config-test',
};

function load(env: Record<string, string>) {
  vi.stubEnv('NODE_ENV', 'test');
  for (const [k, v] of Object.entries({ ...BASE_ENV, ...env })) {
    vi.stubEnv(k, v);
  }
  return loadConfig();
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('DAV_BASE_URL normalization', () => {
  it('accepts a Baikal-style URL with a path', () => {
    expect(load({ DAV_BASE_URL: 'https://dav.example.com/dav.php' }).DAV_BASE_URL).toBe(
      'https://dav.example.com/dav.php',
    );
  });

  it('accepts a Radicale-style root URL with no path', () => {
    expect(load({ DAV_BASE_URL: 'http://localhost:5232' }).DAV_BASE_URL).toBe(
      'http://localhost:5232',
    );
  });

  it('strips a trailing slash so collection URLs do not get a double slash', () => {
    // Collection URLs are built as `${base}/${id}/`; without this, Radicale's
    // root form would produce `http://localhost:5232//personal/`.
    expect(load({ DAV_BASE_URL: 'http://localhost:5232/' }).DAV_BASE_URL).toBe(
      'http://localhost:5232',
    );
    expect(load({ DAV_BASE_URL: 'https://dav.example.com/dav.php/' }).DAV_BASE_URL).toBe(
      'https://dav.example.com/dav.php',
    );
  });

  it('rejects a URL carrying a query string or fragment', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exited');
    }) as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => load({ DAV_BASE_URL: 'http://localhost:5232/?foo=1' })).toThrow('exited');
    expect(exit).toHaveBeenCalledWith(1);
  });
});

describe('RATE_LIMIT_MAX', () => {
  const BASE = { DAV_BASE_URL: 'http://radicale:5232' };

  it('defaults to 1000 requests per minute', () => {
    expect(load(BASE).RATE_LIMIT_MAX).toBe(1000);
  });

  it('accepts a positive integer', () => {
    expect(load({ ...BASE, RATE_LIMIT_MAX: '20000' }).RATE_LIMIT_MAX).toBe(20000);
  });

  it('treats an empty value as unset', () => {
    expect(load({ ...BASE, RATE_LIMIT_MAX: '' }).RATE_LIMIT_MAX).toBe(1000);
  });

  // Zero or a negative number would not mean "off"; refuse it rather than guess.
  it.each(['0', '-5', '1.5', 'lots'])('rejects %s', (value) => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exited');
    }) as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => load({ ...BASE, RATE_LIMIT_MAX: value })).toThrow('exited');
    expect(exit).toHaveBeenCalledWith(1);
  });
});

describe('TRUST_PROXY_IPS', () => {
  const BASE = { DAV_BASE_URL: 'http://radicale:5232' };

  it('defaults to the private-address ranges', () => {
    expect(load(BASE).TRUST_PROXY_IPS).toBe('loopback,uniquelocal');
  });

  it('replaces the default rather than extending it', () => {
    const cfg = load({ ...BASE, TRUST_PROXY: '1', TRUST_PROXY_IPS: '172.18.0.0/16' });
    expect(cfg.TRUST_PROXY_IPS).toBe('172.18.0.0/16');
  });

  it('treats an empty value as unset', () => {
    // Compose passes declared-but-empty variables through as ''.
    expect(load({ ...BASE, TRUST_PROXY_IPS: '' }).TRUST_PROXY_IPS).toBe('loopback,uniquelocal');
  });
});

describe('OIDC settings', () => {
  const OIDC_ENV = {
    DAV_BASE_URL: 'http://radicale:5232',
    OIDC_ISSUER_URL: 'https://idp.example.com/app/',
    OIDC_CLIENT_ID: 'dave',
    OIDC_REDIRECT_URI: 'https://dave.example.com/api/auth/oidc/callback',
  };

  function expectExit(env: Record<string, string>) {
    vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exited');
    }) as never);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => load(env)).toThrow('exited');
    return String(errors.mock.calls[0]?.[0]);
  }

  it('is off by default, with the remote-user defaults filled in', () => {
    const cfg = load({ DAV_BASE_URL: 'http://localhost:5232' });
    expect(isOidcEnabled(cfg)).toBe(false);
    expect(cfg.DAV_REMOTE_USER_HEADER).toBe('X-Remote-User');
    expect(cfg.OIDC_USERNAME_CLAIM).toBe('preferred_username');
  });

  it('treats an empty OIDC_ISSUER_URL as unset', () => {
    // Compose passes declared-but-empty variables through as ''.
    expect(isOidcEnabled(load({ DAV_BASE_URL: 'http://localhost:5232', OIDC_ISSUER_URL: '' }))).toBe(
      false,
    );
  });

  it('is enabled by a complete OIDC configuration', () => {
    expect(isOidcEnabled(load(OIDC_ENV))).toBe(true);
  });

  it.each(['OIDC_CLIENT_ID', 'OIDC_REDIRECT_URI'])('requires %s once an issuer is set', (key) => {
    const msg = expectExit({ ...OIDC_ENV, [key]: '' });
    expect(msg).toContain(`${key} is required`);
  });

  it('requires the openid scope', () => {
    expect(expectExit({ ...OIDC_ENV, OIDC_SCOPES: 'profile email' })).toContain('openid');
  });

  // The sign-in transaction cookie carries the PKCE verifier, so OIDC in
  // production without TRUST_PROXY would hand it out without Secure.
  it('requires TRUST_PROXY when OIDC is enabled in production', () => {
    expect(expectExit({ ...OIDC_ENV, NODE_ENV: 'production' })).toContain('TRUST_PROXY');
  });

  it('starts in production with OIDC once TRUST_PROXY is set', () => {
    const cfg = load({ ...OIDC_ENV, NODE_ENV: 'production', TRUST_PROXY: '1' });
    expect(cfg.TRUST_PROXY).toBe(true);
    expect(isOidcEnabled(cfg)).toBe(true);
  });

  it('still allows OIDC without TRUST_PROXY outside production', () => {
    // An http://localhost dev setup has no proxy and no TLS to inherit.
    expect(isOidcEnabled(load({ ...OIDC_ENV, NODE_ENV: 'development' }))).toBe(true);
  });

  it('leaves non-OIDC production deployments alone', () => {
    // Plain HTTP on a trusted network stays a warning, not a hard failure.
    const cfg = load({ DAV_BASE_URL: 'http://radicale:5232', NODE_ENV: 'production' });
    expect(cfg.TRUST_PROXY).toBe(false);
  });

  it('rejects a header name that could smuggle extra headers', () => {
    expect(expectExit({ ...OIDC_ENV, DAV_REMOTE_USER_HEADER: 'X-User: admin\r\nX' })).toContain(
      'DAV_REMOTE_USER_HEADER',
    );
  });

  describe('DAV_REMOTE_USER_SECRET', () => {
    const SECRET = 'a'.repeat(32);

    it('is optional, with a default header name', () => {
      const cfg = load(OIDC_ENV);
      expect(cfg.DAV_REMOTE_USER_SECRET).toBeUndefined();
      expect(cfg.DAV_REMOTE_USER_SECRET_HEADER).toBe('X-Dave-Proxy-Secret');
    });

    it('treats an empty value as unset', () => {
      expect(load({ ...OIDC_ENV, DAV_REMOTE_USER_SECRET: '' }).DAV_REMOTE_USER_SECRET).toBeUndefined();
    });

    it('accepts a long printable secret', () => {
      expect(load({ ...OIDC_ENV, DAV_REMOTE_USER_SECRET: SECRET }).DAV_REMOTE_USER_SECRET).toBe(SECRET);
    });

    it('rejects a short secret', () => {
      expect(expectExit({ ...OIDC_ENV, DAV_REMOTE_USER_SECRET: 'short' })).toContain('at least 32');
    });

    it.each([
      ['a space', `${SECRET} x`],
      ['a header-splitting CRLF', `${SECRET}\r\nX-Remote-User: admin`],
    ])('rejects a secret containing %s', (_label, value) => {
      expect(expectExit({ ...OIDC_ENV, DAV_REMOTE_USER_SECRET: value })).toContain(
        'DAV_REMOTE_USER_SECRET',
      );
    });

    it('rejects an invalid secret header name', () => {
      expect(
        expectExit({ ...OIDC_ENV, DAV_REMOTE_USER_SECRET_HEADER: 'X-Secret: x\r\nX' }),
      ).toContain('DAV_REMOTE_USER_SECRET_HEADER');
    });

    it('rejects a secret header that collides with the user header, ignoring case', () => {
      // Sharing a name would let one value overwrite the other on the wire.
      expect(
        expectExit({ ...OIDC_ENV, DAV_REMOTE_USER_SECRET_HEADER: 'x-remote-user' }),
      ).toContain('must differ');
    });
  });
});
