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
import { buildTools, ToolArgumentError } from './tools.js';
import { describeApiError } from './google-api.js';

const SERVER_NAME = 'google-mcp-server';
const SERVER_VERSION = '0.1.2';

/**
 * Wires the Google clients and MCP request handlers onto a Server. The HTTP
 * client and credentials are injected so tests can drive the full protocol
 * surface hermetically; the CLI entry point supplies the real fetch-based
 * client and environment-loaded credentials.
 */
export function buildServer(http: HttpClient, credentials: GoogleOAuthCredentials): Server {
  const auth = new GoogleAuthClient(http, credentials);
  const calendar = new GoogleCalendarClient(http, auth);
  const tasks = new GoogleTasksClient(http, auth);
  const tools = buildTools(calendar, tasks);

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
      const message =
        error instanceof ToolArgumentError
          ? error.message
          : error instanceof Error
            ? error.message
            : describeUnknownError(error);
      return { content: [{ type: 'text', text: message }], isError: true };
    }
  });

  return server;
}

function describeUnknownError(error: unknown): string {
  if (error && typeof error === 'object' && 'statusCode' in error && 'body' in error) {
    const { statusCode, body } = error as { statusCode: unknown; body: unknown };
    return describeApiError(Number(statusCode), String(body));
  }
  return String(error);
}

async function main(): Promise<void> {
  loadEnv();
  const server = buildServer(new FetchHttpClient(), loadCredentials());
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
