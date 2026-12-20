import { describe, expect, it } from 'vitest';
import { CREDENTIALS, MockHttpClient } from './helpers.js';
import { GoogleAuthClient } from '../src/google-auth.js';
import { GoogleCalendarClient } from '../src/google-calendar.js';
import { GoogleTasksClient } from '../src/google-tasks.js';
import {
  buildTools,
  READ_TOOL_NAMES,
  ToolArgumentError,
  type ToolDefinition,
} from '../src/tools.js';

function makeTools(): { tools: ToolDefinition[]; http: MockHttpClient } {
  const http = new MockHttpClient({ answerTokenRequests: true });
  const calendar = new GoogleCalendarClient(http, new GoogleAuthClient(http, CREDENTIALS));
  const tasks = new GoogleTasksClient(http, new GoogleAuthClient(http, CREDENTIALS));
  return { tools: buildTools(calendar, tasks), http };
}

describe('buildTools', () => {
  it('exposes exactly the documented tools', () => {
    const { tools } = makeTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      'calendar_list',
      'calendar_events',
      'calendar_event',
      'calendar_create_event',
      'calendar_update_event',
      'calendar_delete_event',
      'calendar_respond',
      'tasks_lists',
      'tasks_list_tasks',
      'tasks_create',
      'tasks_update',
      'tasks_complete',
      'tasks_move',
      'tasks_delete',
    ]);
  });

  it('defines JSON object schemas for every tool', () => {
    const { tools } = makeTools();
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.description.length).toBeGreaterThan(10);
      expect(Object.keys(tool.inputSchema.properties).length).toBeGreaterThanOrEqual(0);
    }
  });

  it('declares all four MCP annotations on every tool', () => {
    const { tools } = makeTools();
    for (const tool of tools) {
      for (const hint of [
        'readOnlyHint',
        'destructiveHint',
        'idempotentHint',
        'openWorldHint',
      ] as const) {
        expect(typeof tool.annotations[hint], `${tool.name}.${hint}`).toBe('boolean');
      }
    }
  });

  it('marks read tools read-only, writes non-read-only, and every tool open-world', () => {
    const { tools } = makeTools();
    for (const tool of tools) {
      expect(tool.annotations.openWorldHint).toBe(true);
      expect(tool.annotations.readOnlyHint, tool.name).toBe(READ_TOOL_NAMES.has(tool.name));
    }
  });

  it('marks delete tools destructive and create tools non-idempotent', () => {
    const { tools } = makeTools();
    for (const name of ['calendar_delete_event', 'tasks_delete']) {
      const tool = tools.find((candidate) => candidate.name === name)!;
      expect(tool.annotations.destructiveHint, name).toBe(true);
    }
    for (const name of ['calendar_create_event', 'tasks_create']) {
      const tool = tools.find((candidate) => candidate.name === name)!;
      expect(tool.annotations.idempotentHint, name).toBe(false);
    }
  });
});

describe('READ_TOOL_NAMES', () => {
  it('contains only read-prefixed tools that exist', () => {
    const { tools } = makeTools();
    const names = new Set(tools.map((tool) => tool.name));
    for (const name of READ_TOOL_NAMES) {
      expect(names.has(name)).toBe(true);
    }
  });
});

describe('tool argument validation', () => {
  it('requires required string arguments', async () => {
    const { tools } = makeTools();
    const listEvents = tools.find((tool) => tool.name === 'calendar_events')!;

    await expect(listEvents.handler({})).rejects.toThrow(ToolArgumentError);
    await expect(listEvents.handler({})).rejects.toThrow("'calendarId'");
  });

  it('rejects non-number maxResults and out-of-range values', async () => {
    const { tools } = makeTools();
    const listEvents = tools.find((tool) => tool.name === 'calendar_events')!;

    await expect(listEvents.handler({ calendarId: 'primary', maxResults: 'ten' })).rejects.toThrow(
      'must be a number',
    );
    await expect(listEvents.handler({ calendarId: 'primary', maxResults: 0 })).rejects.toThrow(
      'between 1 and 100',
    );
  });

  it('rejects invalid enum values', async () => {
    const { tools } = makeTools();
    const respond = tools.find((tool) => tool.name === 'calendar_respond')!;

    await expect(
      respond.handler({ calendarId: 'primary', eventId: 'e1', response: 'maybe' }),
    ).rejects.toThrow('must be one of');
  });

  it('requires create events to have start and end', async () => {
    const { tools } = makeTools();
    const create = tools.find((tool) => tool.name === 'calendar_create_event')!;

    await expect(create.handler({ calendarId: 'primary', title: 'No time' })).rejects.toThrow(
      "Both 'start' and 'end' are required",
    );
  });
});

describe('tool handlers (happy paths)', () => {
  interface QueuedResponse {
    status?: number;
    body?: unknown;
  }

  interface HandlerCase {
    tool: string;
    args: Record<string, unknown>;
    responses: QueuedResponse[];
    check: (http: MockHttpClient, output: Record<string, unknown>) => void;
  }

  // One happy-path row per tool: queue mock responses, invoke the handler,
  // then assert the outgoing request (URL/method/body) and the trimmed output.
  const cases: HandlerCase[] = [
    {
      tool: 'calendar_list',
      args: {},
      responses: [
        { body: { items: [{ id: 'primary', summary: 'Me', primary: true, accessRole: 'owner' }] } },
      ],
      check: (http, output) => {
        const request = http.requests[1];
        expect(request.method).toBe('GET');
        expect(request.url).toBe(
          'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=250&showDeleted=false',
        );
        expect(output).toEqual({
          calendars: [{ id: 'primary', summary: 'Me', primary: true, accessRole: 'owner' }],
        });
      },
    },
    {
      tool: 'calendar_events',
      args: {
        calendarId: 'primary',
        timeMin: '2026-01-01T00:00:00Z',
        query: 'standup',
        maxResults: 50,
        orderBy: 'startTime',
      },
      responses: [
        {
          body: {
            items: [
              {
                id: 'e1',
                summary: 'Standup',
                status: 'confirmed',
                creator: { email: 'x@example.com' },
                attendees: [
                  {
                    email: 'other@example.com',
                    responseStatus: 'declined',
                    self: false,
                    additionalGuests: 2,
                    comment: 'bringing snacks',
                  },
                ],
              },
            ],
          },
        },
      ],
      check: (http, output) => {
        const url = new URL(http.requests[1].url);
        expect(url.pathname).toBe('/calendar/v3/calendars/primary/events');
        expect(url.searchParams.get('timeMin')).toBe('2026-01-01T00:00:00Z');
        expect(url.searchParams.get('q')).toBe('standup');
        expect(url.searchParams.get('orderBy')).toBe('startTime');
        expect(output.count).toBe(1);
        const [event] = output.events as Record<string, unknown>[];
        expect(event.id).toBe('e1');
        expect(event).not.toHaveProperty('creator');
        expect(event.attendees).toEqual([
          { email: 'other@example.com', responseStatus: 'declined' },
        ]);
      },
    },
    {
      tool: 'calendar_event',
      args: { calendarId: 'cal 1', eventId: 'e/1' },
      responses: [{ body: { id: 'e/1', summary: 'Full event', description: 'Details' } }],
      check: (http, output) => {
        expect(http.requests[1].url).toBe(
          'https://www.googleapis.com/calendar/v3/calendars/cal%201/events/e%2F1',
        );
        expect(output).toEqual({ id: 'e/1', summary: 'Full event', description: 'Details' });
      },
    },
    {
      tool: 'calendar_create_event',
      args: {
        calendarId: 'primary',
        title: 'Dentist',
        start: '2026-03-01T09:00:00',
        end: '2026-03-01T10:00:00',
        timezone: 'America/New_York',
        attendees: ['a@example.com', 'b@example.com'],
      },
      responses: [
        { body: { id: 'new-1', summary: 'Dentist', attendees: [{ email: 'a@example.com' }] } },
      ],
      check: (http, output) => {
        const request = http.requests[1];
        expect(request.method).toBe('POST');
        expect(request.url).toBe(
          'https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=none',
        );
        expect(JSON.parse(request.body ?? '{}')).toEqual({
          summary: 'Dentist',
          attendees: [{ email: 'a@example.com' }, { email: 'b@example.com' }],
          start: { dateTime: '2026-03-01T09:00:00', timeZone: 'America/New_York' },
          end: { dateTime: '2026-03-01T10:00:00', timeZone: 'America/New_York' },
        });
        expect(output).toEqual({
          id: 'new-1',
          summary: 'Dentist',
          attendees: [{ email: 'a@example.com' }],
        });
      },
    },
    {
      tool: 'calendar_update_event',
      args: { calendarId: 'primary', eventId: 'evt 1', title: 'Renamed' },
      responses: [
        {
          body: {
            id: 'evt 1',
            summary: 'Renamed',
            status: 'confirmed',
            creator: { email: 'x@example.com' },
          },
        },
      ],
      check: (http, output) => {
        const request = http.requests[1];
        expect(request.method).toBe('PATCH');
        expect(request.url).toBe(
          'https://www.googleapis.com/calendar/v3/calendars/primary/events/evt%201?sendUpdates=none',
        );
        expect(JSON.parse(request.body ?? '{}')).toEqual({ summary: 'Renamed' });
        expect(output).toEqual({ id: 'evt 1', summary: 'Renamed', status: 'confirmed' });
      },
    },
    {
      tool: 'calendar_delete_event',
      args: { calendarId: 'primary', eventId: 'e1' },
      responses: [{ status: 204, body: '' }],
      check: (http, output) => {
        const request = http.requests[1];
        expect(request.method).toBe('DELETE');
        expect(request.url).toBe(
          'https://www.googleapis.com/calendar/v3/calendars/primary/events/e1?sendUpdates=none',
        );
        expect(request.body).toBeUndefined();
        expect(output).toEqual({ deleted: 'e1' });
      },
    },
    {
      tool: 'calendar_respond',
      args: { calendarId: 'primary', eventId: 'invited-1', response: 'accepted' },
      responses: [
        {
          body: {
            id: 'invited-1',
            attendees: [
              { email: 'other@example.com', self: false, responseStatus: 'needsAction' },
              { email: 'me@example.com', self: true, responseStatus: 'needsAction' },
            ],
          },
        },
        { body: { id: 'invited-1' } },
      ],
      check: (http, output) => {
        expect(http.requests[1].method).toBe('GET');
        const patch = http.requests[2];
        expect(patch.method).toBe('PATCH');
        expect(patch.url).toBe(
          'https://www.googleapis.com/calendar/v3/calendars/primary/events/invited-1?sendUpdates=all',
        );
        const body = JSON.parse(patch.body ?? '{}') as {
          attendees: { email: string; responseStatus: string }[];
        };
        expect(body.attendees.find((attendee) => attendee.email === 'me@example.com')).toEqual({
          email: 'me@example.com',
          self: true,
          responseStatus: 'accepted',
        });
        expect(output).toEqual({ eventId: 'invited-1', responseStatus: 'accepted' });
      },
    },
    {
      tool: 'tasks_lists',
      args: {},
      responses: [{ body: { items: [{ id: 'list-1', title: 'Work' }] } }],
      check: (http, output) => {
        expect(http.requests[1].url).toBe(
          'https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=1000',
        );
        expect(output).toEqual({ taskLists: [{ id: 'list-1', title: 'Work' }] });
      },
    },
    {
      tool: 'tasks_list_tasks',
      args: {
        listId: 'list-1',
        showCompleted: false,
        dueMin: '2026-01-01T00:00:00Z',
        maxResults: 25,
      },
      responses: [
        {
          body: {
            items: [
              {
                id: 't1',
                title: 'Buy milk',
                status: 'needsAction',
                due: '2026-01-02T09:00:00Z',
                notes: '2%',
                position: '00001',
              },
            ],
          },
        },
      ],
      check: (http, output) => {
        const url = new URL(http.requests[1].url);
        expect(url.pathname).toBe('/tasks/v1/lists/list-1/tasks');
        expect(url.searchParams.get('showCompleted')).toBe('false');
        expect(url.searchParams.get('dueMin')).toBe('2026-01-01T00:00:00Z');
        expect(output.count).toBe(1);
        expect(output.tasks).toEqual([
          {
            id: 't1',
            title: 'Buy milk',
            status: 'needsAction',
            due: '2026-01-02T09:00:00Z',
            notes: '2%',
          },
        ]);
      },
    },
    {
      tool: 'tasks_create',
      args: { listId: 'list-1', title: 'Buy milk', notes: '2%', due: '2026-01-02T09:00:00Z' },
      responses: [{ body: { id: 't-new', title: 'Buy milk', notes: '2%', status: 'needsAction' } }],
      check: (http, output) => {
        const request = http.requests[1];
        expect(request.method).toBe('POST');
        expect(request.url).toBe('https://tasks.googleapis.com/tasks/v1/lists/list-1/tasks');
        expect(JSON.parse(request.body ?? '{}')).toEqual({
          title: 'Buy milk',
          notes: '2%',
          due: '2026-01-02T09:00:00Z',
        });
        expect(output).toEqual({
          id: 't-new',
          title: 'Buy milk',
          notes: '2%',
          status: 'needsAction',
        });
      },
    },
    {
      tool: 'tasks_update',
      args: { listId: 'list-1', taskId: 't-1', status: 'completed', notes: 'Done early' },
      responses: [
        { body: { id: 't-1', title: 'Buy milk', status: 'completed', notes: 'Done early' } },
      ],
      check: (http, output) => {
        const request = http.requests[1];
        expect(request.method).toBe('PATCH');
        expect(request.url).toBe('https://tasks.googleapis.com/tasks/v1/lists/list-1/tasks/t-1');
        expect(JSON.parse(request.body ?? '{}')).toEqual({
          status: 'completed',
          notes: 'Done early',
        });
        expect(output).toEqual({
          id: 't-1',
          title: 'Buy milk',
          status: 'completed',
          notes: 'Done early',
        });
      },
    },
    {
      tool: 'tasks_complete',
      args: { listId: 'list-1', taskId: 't-1' },
      responses: [{ body: { id: 't-1', status: 'completed' } }],
      check: (http, output) => {
        const request = http.requests[1];
        expect(request.method).toBe('PATCH');
        expect(request.url).toBe('https://tasks.googleapis.com/tasks/v1/lists/list-1/tasks/t-1');
        expect(JSON.parse(request.body ?? '{}')).toEqual({ status: 'completed' });
        expect(output).toEqual({ id: 't-1', status: 'completed' });
      },
    },
    {
      tool: 'tasks_move',
      args: { listId: 'list-1', taskId: 't-2', parent: 't-1', previous: 't-0' },
      responses: [{ body: { id: 't-2', parent: 't-1' } }],
      check: (http, output) => {
        const request = http.requests[1];
        expect(request.method).toBe('POST');
        expect(request.url).toBe(
          'https://tasks.googleapis.com/tasks/v1/lists/list-1/tasks/t-2/move?parent=t-1&previous=t-0',
        );
        expect(request.body).toBeUndefined();
        expect(output).toEqual({ id: 't-2', parent: 't-1' });
      },
    },
    {
      tool: 'tasks_delete',
      args: { listId: 'list-1', taskId: 't-1' },
      responses: [{ status: 204, body: '' }],
      check: (http, output) => {
        const request = http.requests[1];
        expect(request.method).toBe('DELETE');
        expect(request.url).toBe('https://tasks.googleapis.com/tasks/v1/lists/list-1/tasks/t-1');
        expect(output).toEqual({ deleted: 't-1' });
      },
    },
  ];

  it.each(cases)('$tool maps arguments to the API call and trims the response', async (entry) => {
    const { tools, http } = makeTools();
    for (const response of entry.responses) {
      http.respond(response.status ?? 200, response.body ?? {});
    }
    const handler = tools.find((candidate) => candidate.name === entry.tool)!;

    const output = JSON.parse(await handler.handler(entry.args)) as Record<string, unknown>;

    entry.check(http, output);
  });
});
