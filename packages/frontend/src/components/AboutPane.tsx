import { useQuery } from '@tanstack/react-query';
import { ExternalLink, FileText, GitBranch, Scale } from 'lucide-react';
import { SOURCE_REPO_URL } from '../lib/utils';

interface ThirdPartyPackage {
  name: string;
  version: string;
  license: string;
  homepage: string | null;
}

// Written next to index.html by the build (vite-plugins/thirdPartyLicenses.ts).
const LICENSES_JSON = '/third-party-licenses.json';
const LICENSES_TXT = '/third-party-licenses.txt';
// DAVe's own AGPL text, served locally so every deployment and fork links its own copy.
const APP_LICENSE_TXT = '/LICENSE.txt';

async function fetchThirdPartyPackages(): Promise<ThirdPartyPackage[]> {
  const res = await fetch(LICENSES_JSON);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as ThirdPartyPackage[];
}

const LINK_CLASS =
  'inline-flex items-center gap-1.5 text-sm text-primary underline-offset-2 hover:underline';

/**
 * Settings → About: the version, DAVe's licence and source (the offer AGPL §13
 * asks for, alongside the one on the login page), and the licences of the
 * third-party packages the web client is built from.
 */
export default function AboutPane() {
  const packagesQuery = useQuery({
    queryKey: ['third-party-licenses'],
    queryFn: fetchThirdPartyPackages,
    // Fixed for a given build.
    staleTime: Infinity,
    retry: false,
  });
  const packages = packagesQuery.data ?? [];

  return (
    <>
      <div className="flex items-center gap-3">
        <img src="/favicon.svg" alt="" className="h-10 w-10" />
        <div>
          <p className="text-base font-semibold">DAVe</p>
          <p className="text-xs text-muted-foreground">Version {__APP_VERSION__}</p>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        A web client for your CalDAV and CardDAV server: contacts, calendars, tasks, notes and
        journals.
      </p>

      <section className="space-y-2">
        <h3 className="text-sm font-medium">License</h3>
        <p className="text-sm">
          DAVe is free software, licensed under the GNU Affero General Public License v3.0 only. Its
          source code is available from the project repository.
        </p>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <a
            href={SOURCE_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={LINK_CLASS}
          >
            <GitBranch className="h-3.5 w-3.5" />
            Source code
          </a>
          <a
            href={APP_LICENSE_TXT}
            target="_blank"
            rel="noopener noreferrer"
            className={LINK_CLASS}
          >
            <Scale className="h-3.5 w-3.5" />
            AGPL-3.0 license text
          </a>
        </div>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-medium">Third-party software</h3>
        <p className="text-sm">
          The web client includes these open-source packages, each under its own license.
        </p>
        <a href={LICENSES_TXT} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
          <FileText className="h-3.5 w-3.5" />
          Full license texts
        </a>

        {packagesQuery.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
        {packagesQuery.isError && (
          // The dev server has no build output; production always does.
          <p className="text-sm text-muted-foreground">
            The list is generated when the app is built.
          </p>
        )}
        {packages.length > 0 && (
          <ul
            aria-label="Third-party packages"
            className="divide-y divide-border rounded-md border border-border text-sm"
          >
            {packages.map((p) => (
              <li
                key={`${p.name}@${p.version}`}
                className="flex items-baseline justify-between gap-3 px-3 py-1.5"
              >
                <span className="min-w-0 truncate">
                  {p.homepage ? (
                    <a
                      href={p.homepage}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:underline underline-offset-2"
                    >
                      {p.name}
                      <ExternalLink className="ml-1 inline h-3 w-3 text-muted-foreground" />
                    </a>
                  ) : (
                    p.name
                  )}{' '}
                  <span className="text-xs text-muted-foreground tabular-nums">{p.version}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{p.license}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
