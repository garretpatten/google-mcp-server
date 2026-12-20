import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CREDENTIALS, MockHttpClient } from './helpers.js';
import { buildServer } from '../src/index.js';

const TOOL_NAMES = [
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
];

/** Connects a real MCP Client to a hermetic in-memory buildServer instance. */
async function connect(
  http: MockHttpClient,
  options: Parameters<typeof buildServer>[2] = {},
): Promise<Client> {
  const server = buildServer(http, CREDENTIALS, options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(clientTransport);
  return client;
}

function firstText(result: unknown): string {
  const block = (result as { content?: unknown[] }).content?.[0];
  expect(block, 'text content block').toBeDefined();
  const text = block as { type: string; text: string };
  expect(text.type).toBe('text');
  return text.text;
}

describe('MCP protocol boundary', () => {
  it('lists every tool with a description, object schema, and annotations', async () => {
    const client = await connect(new MockHttpClient({ answerTokenRequests: true }));

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual(TOOL_NAMES);
    for (const tool of tools) {
      expect(tool.description?.length, `${tool.name} description`).toBeGreaterThan(10);
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.annotations).toBeDefined();
    }
  });

  it('returns tool output as text content on success', async () => {
    const http = new MockHttpClient({ answerTokenRequests: true });
    http.respond(200, {
      items: [{ id: 'primary', summary: 'Me', primary: true, accessRole: 'owner' }],
    });
    const client = await connect(http);

    const result = await client.callTool({ name: 'calendar_list', arguments: {} });

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(firstText(result))).toEqual({
      calendars: [{ id: 'primary', summary: 'Me', primary: true, accessRole: 'owner' }],
    });
  });

  it('reports unknown tools as errors', async () => {
    const client = await connect(new MockHttpClient({ answerTokenRequests: true }));

    const result = await client.callTool({ name: 'not_a_tool', arguments: {} });

    expect(result.isError).toBe(true);
    expect(firstText(result)).toBe('Unknown tool: not_a_tool');
  });

  it('surfaces API errors as isError responses', async () => {
    const http = new MockHttpClient({ answerTokenRequests: true });
    http.respond(403, { error: { message: 'Calendar API has not been enabled' } });
    const client = await connect(http);

    const result = await client.callTool({ name: 'calendar_list', arguments: {} });

    expect(result.isError).toBe(true);
    const text = firstText(result);
    expect(text).toContain('Google API error (HTTP 403)');
    expect(text).toContain('Calendar API has not been enabled');
  });

  it('surfaces tool argument errors as isError responses', async () => {
    const client = await connect(new MockHttpClient({ answerTokenRequests: true }));

    const result = await client.callTool({ name: 'calendar_events', arguments: {} });

    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain("'calendarId'");
  });

  it('exposes only read tools in read-only mode', async () => {
    const client = await connect(new MockHttpClient({ answerTokenRequests: true }), {
      readOnly: true,
    });

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'calendar_event',
      'calendar_events',
      'calendar_list',
      'tasks_list_tasks',
      'tasks_lists',
    ]);
  });

  it('rejects write tools as unknown in read-only mode', async () => {
    const http = new MockHttpClient({ answerTokenRequests: true });
    const client = await connect(http, { readOnly: true });

    const result = await client.callTool({
      name: 'tasks_create',
      arguments: { listId: 'l1', title: 'Dentist' },
    });

    expect(result.isError).toBe(true);
    expect(firstText(result)).toBe('Unknown tool: tasks_create');
    expect(http.requests).toHaveLength(0);
  });
});
