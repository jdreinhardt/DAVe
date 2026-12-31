import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { DbInstance as DatabaseSync } from '../db/index.js';
import type { Config } from '../config.js';
import type { EventJson, UpdateEventRequest } from '@dave/shared';
import { createEvent, updateEvent, moveEvent, deleteEvent, updateEventScoped, deleteEventScoped } from '../lib/dav.js';
import { requireAuth } from '../plugins/session.js';
import { replyDavError } from '../lib/davErrorReply.js';

async function handleDavError(
  e: unknown,
  req: FastifyRequest,
  reply: FastifyReply,
  app: FastifyInstance,
  db: DatabaseSync,
): Promise<void> {
  await replyDavError(e, req, reply, app.log, db, {
    item: 'event',
    collection: 'calendar',
    failed: 'Failed to communicate with the DAV server',
  });
}

export async function eventsRoutes(
  app: FastifyInstance,
  opts: { config: Config; db: DatabaseSync },
) {
  const { config, db } = opts;

  // ── Create ──────────────────────────────────────────────────────────────────

  app.post<{ Params: { id: string }; Body: { data: EventJson } }>(
    '/api/calendars/:id/events',
    { preHandler: requireAuth },
    async (req, reply) => {
      const { data } = req.body;
      if (!data) {
        return reply.status(400).send({ error: 'Missing event data', statusCode: 400 });
      }
      try {
        const result = await createEvent(req.sessionData!, req.params.id, data, config);
        return reply.status(201).send(result);
      } catch (e) {
        await handleDavError(e, req, reply, app, db);
      }
    },
  );

  // ── Update ──────────────────────────────────────────────────────────────────

  app.put<{ Params: { eventId: string }; Body: UpdateEventRequest }>(
    '/api/events/:eventId',
    { preHandler: requireAuth },
    async (req, reply) => {
      const { data, etag, scope } = req.body;
      if (!data || !etag) {
        return reply.status(400).send({ error: 'Missing data or etag', statusCode: 400 });
      }
      if (!data.calendarId) {
        return reply.status(400).send({ error: 'Missing calendarId in event data', statusCode: 400 });
      }
      try {
        const { oldCalendarId } = req.body;
        const isMove = !!oldCalendarId && oldCalendarId !== data.calendarId;
        const result = isMove
          ? await moveEvent(req.sessionData!, oldCalendarId, req.params.eventId, data, etag, scope, config)
          : scope != null
            ? await updateEventScoped(req.sessionData!, data.calendarId, req.params.eventId, data, etag, scope, config)
            : await updateEvent(req.sessionData!, data.calendarId, req.params.eventId, data, etag, config);
        return reply.send(result);
      } catch (e) {
        await handleDavError(e, req, reply, app, db);
      }
    },
  );

  // ── Delete ──────────────────────────────────────────────────────────────────

  app.delete<{
    Params: { eventId: string };
    Querystring: {
      etag: string;
      calendarId: string;
      scope?: string;
      recurrenceId?: string;
      allDay?: string;
    };
  }>(
    '/api/events/:eventId',
    { preHandler: requireAuth },
    async (req, reply) => {
      const { etag, calendarId, scope: scopeParam, recurrenceId, allDay: allDayParam } = req.query;
      if (!etag || !calendarId) {
        return reply.status(400).send({ error: 'Missing etag or calendarId query parameter', statusCode: 400 });
      }
      const scope = (scopeParam === 'this' || scopeParam === 'following') ? scopeParam : 'all';
      const allDay = allDayParam === 'true';
      try {
        if (scope === 'all') {
          await deleteEvent(req.sessionData!, calendarId, req.params.eventId, etag, config);
        } else {
          if (!recurrenceId) {
            return reply.status(400).send({ error: 'recurrenceId required for scoped delete', statusCode: 400 });
          }
          await deleteEventScoped(req.sessionData!, calendarId, req.params.eventId, etag, scope, recurrenceId, allDay, config);
        }
        return reply.status(204).send();
      } catch (e) {
        await handleDavError(e, req, reply, app, db);
      }
    },
  );
}
