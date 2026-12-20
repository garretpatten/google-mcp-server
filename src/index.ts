#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { loadCredentials, loadEnv, type GoogleOAuthCredentials } from './config.js';
import { FetchHttpClient, type HttpClient } from './http.js';
import { GoogleAuthClient } from './google-auth.js';
import { GoogleCalendarClient } from './google-calendar.js';
import { GoogleTasksClient } from './google-tasks.js';
import { buildTools } from './tools.js';

const SERVER_NAME = 'google-mcp-server';
const SERVER_VERSION = '0.1.2';

/**
 * Wires the Google clients and MCP request handlers onto a Server. The HTTP
 * client and credentials are injected so tests can drive the full protocol
 * surface hermetically; the CLI entry point supplies the real fetch-based
 * client and environment-loaded credentials.
 */
export function buildServer(
  http: HttpClient,
  credentials: GoogleOAuthCredentials,
  options: { readOnly?: boolean } = {},
): Server {
  const auth = new GoogleAuthClient(http, credentials);
  const calendar = new GoogleCalendarClient(http, auth);
  const tasks = new GoogleTasksClient(http, auth);
  const tools = buildTools(calendar, tasks, options);

  const server = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const tool = tools.find((candidate) => candidate.name === toolName);
    if (!tool) {
      return {
        content: [{ type: 'text', text: `Unknown tool: ${toolName}` }],
        isError: true,
      };
    }

    try {
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      const text = await tool.handler(args);
      return { content: [{ type: 'text', text }] };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { content: [{ type: 'text', text: message }], isError: true };
    }
  });

  return server;
}

async function main(): Promise<void> {
  loadEnv();
  const server = buildServer(new FetchHttpClient(), loadCredentials(), {
    readOnly: process.env.GOOGLE_MCP_READ_ONLY === '1',
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

/**
 * True when this module was launched as the process entry point. Importing
 * the module (e.g. from tests) must not start the stdio server.
 */
function isMainModule(): boolean {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
