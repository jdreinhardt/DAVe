// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectLicenses,
  packageDirFromModuleId,
  readAppLicense,
} from '../../vite-plugins/thirdPartyLicenses';

describe('packageDirFromModuleId', () => {
  it('finds the package a bundled file belongs to', () => {
    expect(packageDirFromModuleId('/app/node_modules/react/cjs/react.production.js')).toBe(
      '/app/node_modules/react',
    );
    expect(packageDirFromModuleId('/app/node_modules/@fullcalendar/core/index.js')).toBe(
      '/app/node_modules/@fullcalendar/core',
    );
  });

  it('uses the innermost node_modules for nested copies', () => {
    expect(
      packageDirFromModuleId('/app/node_modules/a/node_modules/@scope/b/lib/x.js?commonjs-proxy'),
    ).toBe('/app/node_modules/a/node_modules/@scope/b');
  });

  it("leaves the app's own code and virtual modules out", () => {
    expect(packageDirFromModuleId('/app/packages/frontend/src/App.tsx')).toBeNull();
    expect(packageDirFromModuleId('/app/packages/shared/src/index.ts')).toBeNull();
    expect(packageDirFromModuleId('\0vite/preload-helper.js')).toBeNull();
  });
});

describe('collectLicenses', () => {
  let root: string;
  const pkg = (name: string, json: object, files: Record<string, string> = {}) => {
    const dir = path.join(root, 'node_modules', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, ...json }));
    for (const [f, text] of Object.entries(files)) writeFileSync(path.join(dir, f), text);
    return dir;
  };

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'dave-licenses-'));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('lists each package once, sorted, with its license text', () => {
    const zed = pkg(
      'zed',
      { version: '1.0.0', license: 'MIT', repository: 'git+https://github.com/x/zed.git' },
      { LICENSE: 'MIT License\n\nCopyright (c) Zed' },
    );
    const scoped = pkg(
      '@s/alpha',
      { version: '2.1.0', license: { type: 'BSD-3-Clause' }, repository: 'github:s/alpha' },
      { 'LICENSE.md': 'BSD text' },
    );
    const bare = pkg('bare', { version: '0.1.0', license: 'ISC' });

    const { packages, text } = collectLicenses([zed, scoped, bare, zed]);
    expect(packages).toEqual([
      {
        name: '@s/alpha',
        version: '2.1.0',
        license: 'BSD-3-Clause',
        homepage: 'https://github.com/s/alpha',
      },
      { name: 'bare', version: '0.1.0', license: 'ISC', homepage: null },
      { name: 'zed', version: '1.0.0', license: 'MIT', homepage: 'https://github.com/x/zed' },
    ]);
    expect(text).toContain('Copyright (c) Zed');
    expect(text).toContain('BSD text');
    // A package without a license file still gets an entry saying what it declares.
    expect(text).toMatch(/bare 0\.1\.0\nLicense: ISC[\s\S]*declares "ISC"/);
  });
});

describe('readAppLicense', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'dave-app-license-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reads the repository's AGPL text", () => {
    const repoLicense = fileURLToPath(new URL('../../../../LICENSE', import.meta.url));
    expect(readAppLicense(repoLicense)).toMatch(/^\s*GNU AFFERO GENERAL PUBLIC LICENSE/);
  });

  // The build must fail rather than ship without the licence (e.g. a Docker
  // build context that leaves LICENSE out).
  it('fails when the file is missing', () => {
    expect(() => readAppLicense(path.join(dir, 'LICENSE'))).toThrow(/not found/);
  });

  it('fails when the file is some other licence', () => {
    const other = path.join(dir, 'OTHER');
    writeFileSync(other, 'MIT License');
    expect(() => readAppLicense(other)).toThrow(/not the GNU AGPL/);
  });
});
