import type { FastifyBaseLogger, FastifyReply, FastifyRequest } from 'fastify';
import type { DbInstance } from '../db/index.js';
import { deleteSession } from '../services/session.js';
import { COOKIE_NAME } from '../plugins/session.js';

/** What a route calls the things it writes, for its error messages. */
export interface DavErrorWording {
  /** The object, e.g. "event". */
  item: string;
  /** Its collection, e.g. "calendar". */
  collection: string;
  /** The message for a real failure (a 5xx or a network error). */
  failed: string;
}

/**
 * Answers a failed DAV write. `lib/dav.ts` has already turned the server's status
 * into one that means the same on every server (see `writeFailure` there), so the
 * mapping here is by status alone:
 *
 * - 400: DAVe refused the request (a bad target or id), or the server refused the data.
 * - 401: the stored credentials no longer work; the session ends.
 * - 403: the collection doesn't allow the change (read-only, shared without write access).
 * - 404: the collection no longer exists.
 * - 409: another object in the collection already has this UID.
 * - 412: the object changed, or was deleted, since the client loaded it.
 *
 * Anything else is a failure of the server or the connection: 502, and logged.
 * The refusals above are expected outcomes, not errors, so they aren't.
 */
export async function replyDavError(
  e: unknown,
  req: FastifyRequest,
  reply: FastifyReply,
  log: FastifyBaseLogger,
  db: DbInstance,
  wording: DavErrorWording,
): Promise<void> {
  const err = e as { statusCode?: number; message?: string };
  const code = err.statusCode;
  const { item, collection } = wording;
  const send = (statusCode: number, error: string) =>
    reply.status(statusCode).send({ error, statusCode });

  if (code === 400) return void (await send(400, 'Invalid request'));
  if (code === 401 || /\b401\b|unauthorized/i.test(err.message ?? '')) {
    if (req.sessionId) deleteSession(req.sessionId, db);
    reply.clearCookie(COOKIE_NAME, { path: '/' });
    return void (await send(401, 'Session expired, please log in again'));
  }
  if (code === 403) {
    return void (await send(403, `You don't have permission to change this ${collection}.`));
  }
  if (code === 404) {
    return void (await send(404, `This ${collection} no longer exists. Reload and try again.`));
  }
  if (code === 409) {
    const article = /^[aeiou]/i.test(item) ? 'An' : 'A';
    return void (await send(409, `${article} ${item} with this UID already exists.`));
  }
  if (code === 412) {
    return void (await send(
      412,
      `This ${item} was changed or deleted elsewhere. Reload to see the latest version.`,
    ));
  }

  log.error({ err: e }, `DAV ${item} write failed`);
  await send(502, wording.failed);
}
