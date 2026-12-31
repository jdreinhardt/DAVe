export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** A write refused because the item changed or was deleted since it was loaded (412). */
export function isConflict(err: unknown): boolean {
  return err instanceof ApiError && err.statusCode === 412;
}

/**
 * Refusals the server explains in its message (see `replyDavError` in the
 * backend): no permission (403), the collection is gone (404), the UID is taken
 * (409), changed or deleted elsewhere (412). Retrying won't help with any of them,
 * so the user needs the reason, not "please try again".
 */
const EXPLAINED = new Set([403, 404, 409, 412]);

/** What to tell the user about a failed write: the server's reason, or `fallback`. */
export function writeErrorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError && EXPLAINED.has(err.statusCode) ? err.message : fallback;
}

/**
 * The failure part of a bulk action's summary, from its `Promise.allSettled`
 * results: '' when nothing failed, " (2 failed: <reason>)" when every failure
 * has the same explained reason, " (2 failed)" otherwise.
 */
export function bulkFailureNote(results: PromiseSettledResult<unknown>[]): string {
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed.length === 0) return '';
  const reasons = new Set(failed.map((r) => writeErrorMessage(r.reason, '')));
  const [reason] = reasons;
  return reasons.size === 1 && reason
    ? ` (${failed.length} failed: ${reason})`
    : ` (${failed.length} failed)`;
}

export async function apiFetch<T>(
  url: string,
  options?: RequestInit,
): Promise<T> {
  const hasBody = options?.body != null;
  const res = await fetch(url, {
    ...options,
    credentials: 'include', // always send the session cookie
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...options?.headers,
    },
  });

  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // ignore parse failure — keep generic message
    }
    throw new ApiError(res.status, message);
  }

  // 204 No Content — return null cast to T
  if (res.status === 204) return null as T;
  return res.json() as Promise<T>;
}

export async function apiPost<T>(url: string, body: unknown): Promise<T> {
  return apiFetch<T>(url, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function buildQueryString(params: object): string {
  const q = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val !== undefined && val !== '') q.set(key, String(val));
  }
  return q.toString();
}
