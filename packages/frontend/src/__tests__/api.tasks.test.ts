import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { TaskJson } from '@dave/shared';
import { createTask, fetchTask, fetchTasks, updateTask } from '../api/tasks.js';
import { setDisplayZone } from '../lib/timeZone';

// The server measures "today" for recurring tasks (default due, roll-forward on
// completion) in the zone the client sends, so every tasks call must send it.

const server = setupServer();
const seen: URL[] = [];

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  setDisplayZone('Asia/Tokyo');
});
afterEach(() => {
  server.resetHandlers();
  seen.length = 0;
});
afterAll(() => {
  server.close();
  setDisplayZone('auto');
});

const task = { uid: 't1' } as TaskJson;
const record = ({ request }: { request: Request }) => {
  seen.push(new URL(request.url));
  return HttpResponse.json({ data: task, tasks: [] });
};

describe('tasks API sends the display zone', () => {
  it('on create, update, list and get', async () => {
    server.use(
      http.post('/api/tasks', record),
      http.put('/api/tasks/:uid', record),
      http.get('/api/tasks', record),
      http.get('/api/tasks/:uid', record),
    );
    await createTask(task);
    await updateTask('t1', task, '"e"');
    await fetchTasks({ status: 'NEEDS-ACTION' });
    await fetchTask('t1');
    expect(seen.map((u) => u.searchParams.get('tz'))).toEqual([
      'Asia/Tokyo',
      'Asia/Tokyo',
      'Asia/Tokyo',
      'Asia/Tokyo',
    ]);
  });
});
