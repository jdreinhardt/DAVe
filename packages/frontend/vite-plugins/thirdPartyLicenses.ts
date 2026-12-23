import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

/**
 * Writes the licences of the third-party packages in the frontend bundle.
 *
 * The bundler drops licence comments when it minifies, so the JavaScript a
 * browser downloads carries none of the copyright and permission notices that
 * MIT, BSD, ISC and similar licences ask to travel with the code. This plugin
 * puts them back as two files next to index.html:
 *
 *   third-party-licenses.json  name, version, licence, homepage per package
 *                              (the list in Settings → About)
 *   third-party-licenses.txt   the same, with each package's full licence text
 *   LICENSE.txt                DAVe's own licence (the AGPL), copied from the
 *                              repository root so every build and image carries it
 *
 * The list comes from the modules that actually ended up in the bundle, not
 * from package.json, so transitive dependencies are covered and build-only
 * tools are not.
 */

export interface ThirdPartyPackage {
  name: string;
  version: string;
  license: string;
  homepage: string | null;
}

/** Packages whose output reaches the browser without passing through a JS module. */
const ALWAYS_INCLUDED = [
  // Tailwind generates the stylesheet, including its preflight reset.
  'tailwindcss',
];

/**
 * The package directory a bundled module belongs to, or null for the app's own
 * code. Handles scoped names and nested node_modules (the innermost one wins).
 */
export function packageDirFromModuleId(id: string): string | null {
  // Virtual modules (\0-prefixed) and query strings aren't files.
  const file = id.replace(/^\0/, '').split('?')[0]!.replace(/\\/g, '/');
  const marker = '/node_modules/';
  const at = file.lastIndexOf(marker);
  if (at === -1) return null;
  const rest = file.slice(at + marker.length).split('/');
  const nameParts = rest[0]?.startsWith('@') ? rest.slice(0, 2) : rest.slice(0, 1);
  if (nameParts.length === 0 || nameParts.some((p) => !p)) return null;
  return file.slice(0, at + marker.length) + nameParts.join('/');
}

const LICENSE_FILE = /^(licen[sc]e|copying|notice)(\.(md|txt|markdown))?$/i;

function readLicenseTexts(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries
    .filter((f) => LICENSE_FILE.test(f) || /^licen[sc]e[-_.]/i.test(f))
    .sort()
    .map((f) => readFileSync(path.join(dir, f), 'utf8').trim());
}

interface PackageJson {
  name?: string;
  version?: string;
  license?: string | { type?: string };
  licenses?: { type?: string }[];
  homepage?: string;
  repository?: string | { url?: string };
}

function licenseOf(pkg: PackageJson): string {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license?.type) return pkg.license.type;
  const types = pkg.licenses?.map((l) => l.type).filter(Boolean);
  return types?.length ? types.join(' OR ') : 'UNKNOWN';
}

function homepageOf(pkg: PackageJson): string | null {
  const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  const url = pkg.homepage ?? repo ?? null;
  if (!url) return null;
  // "git+https://github.com/x/y.git" and "github:x/y" → a browsable URL.
  const cleaned = url
    .replace(/^git\+/, '')
    .replace(/\.git$/, '')
    .replace(/^git:\/\//, 'https://');
  if (/^github:/.test(cleaned)) return `https://github.com/${cleaned.slice('github:'.length)}`;
  if (/^[\w.-]+\/[\w.-]+$/.test(cleaned)) return `https://github.com/${cleaned}`;
  return /^https?:\/\//.test(cleaned) ? cleaned : null;
}

/**
 * The licence summary and full text for a set of package directories. Exported
 * for tests; the plugin feeds it the bundle's packages.
 */
export function collectLicenses(packageDirs: Iterable<string>): {
  packages: ThirdPartyPackage[];
  text: string;
} {
  const seen = new Map<string, { pkg: ThirdPartyPackage; texts: string[] }>();
  for (const dir of packageDirs) {
    const manifest = path.join(dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const json = JSON.parse(readFileSync(manifest, 'utf8')) as PackageJson;
    if (!json.name) continue;
    const key = `${json.name}@${json.version ?? ''}`;
    if (seen.has(key)) continue;
    seen.set(key, {
      pkg: {
        name: json.name,
        version: json.version ?? '',
        license: licenseOf(json),
        homepage: homepageOf(json),
      },
      texts: readLicenseTexts(dir),
    });
  }

  const entries = [...seen.values()].sort(
    (a, b) => a.pkg.name.localeCompare(b.pkg.name) || a.pkg.version.localeCompare(b.pkg.version),
  );
  const rule = '='.repeat(78);
  const text = [
    'Third-party software in the DAVe web client',
    '',
    'DAVe itself is licensed under the GNU Affero General Public License v3.0',
    'only. The packages below are bundled into the web client and remain under',
    'their own licenses, reproduced here.',
    '',
    ...entries.flatMap(({ pkg, texts }) => [
      rule,
      `${pkg.name} ${pkg.version}`,
      `License: ${pkg.license}`,
      ...(pkg.homepage ? [pkg.homepage] : []),
      rule,
      '',
      texts.length > 0
        ? texts.join('\n\n')
        : `(This package includes no license file; its package.json declares "${pkg.license}".)`,
      '',
    ]),
  ].join('\n');

  return { packages: entries.map((e) => e.pkg), text };
}

/** The repository's LICENSE, relative to the frontend package (the Vite root). */
const APP_LICENSE = '../../LICENSE';

/**
 * Reads DAVe's own licence text. Throws rather than building without it: the
 * AGPL asks for a copy of the licence to go with every copy of the program, and
 * a build that silently dropped it would ship that way. In Docker, the file has
 * to be in the build context and copied in by the Dockerfile.
 */
export function readAppLicense(file: string): string {
  if (!existsSync(file)) {
    throw new Error(`DAVe's LICENSE was not found at ${file}; the build must include it.`);
  }
  const text = readFileSync(file, 'utf8');
  if (!text.includes('GNU AFFERO GENERAL PUBLIC LICENSE')) {
    throw new Error(`${file} is not the GNU AGPL text DAVe is licensed under.`);
  }
  return text;
}

export function thirdPartyLicenses(): Plugin {
  let root = process.cwd();
  return {
    name: 'dave:third-party-licenses',
    apply: 'build',
    configResolved(config) {
      root = config.root;
    },
    generateBundle(_options, bundle) {
      const dirs = new Set<string>();
      for (const file of Object.values(bundle)) {
        if (file.type !== 'chunk') continue;
        for (const id of file.moduleIds) {
          const dir = packageDirFromModuleId(id);
          if (dir) dirs.add(dir);
        }
      }
      for (const name of ALWAYS_INCLUDED) {
        const dir = resolvePackageDir(name, root);
        if (dir) dirs.add(dir);
      }
      const { packages, text } = collectLicenses(dirs);
      this.emitFile({
        type: 'asset',
        fileName: 'third-party-licenses.json',
        source: JSON.stringify(packages, null, 2) + '\n',
      });
      this.emitFile({ type: 'asset', fileName: 'third-party-licenses.txt', source: text + '\n' });
      this.emitFile({
        type: 'asset',
        fileName: 'LICENSE.txt',
        source: readAppLicense(path.resolve(root, APP_LICENSE)),
      });
    },
  };
}

/** Finds `name` in the nearest node_modules above `from`, as Node would. */
function resolvePackageDir(name: string, from: string): string | null {
  let dir = path.resolve(from);
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name);
    if (existsSync(path.join(candidate, 'package.json'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
