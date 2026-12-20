import { afterEach, describe, expect, it, vi } from 'vitest';
import { FetchHttpClient } from '../src/http.js';

describe('FetchHttpClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the request through fetch and returns status and body', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push([url, init]);
        return { status: 201, text: async () => 'created' };
      }),
    );
    const client = new FetchHttpClient();

    const result = await client.request(
      'POST',
      'https://example.test/api',
      { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      '{"title":"Dentist"}',
    );

    expect(result).toEqual({ statusCode: 201, body: 'created' });
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0];
    expect(url).toBe('https://example.test/api');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      Authorization: 'Bearer tok',
      'Content-Type': 'application/json',
    });
    expect(init?.body).toBe('{"title":"Dentist"}');
  });

  it('applies a timeout abort signal to every request', async () => {
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        signal = init?.signal;
        return { status: 200, text: async () => 'ok' };
      }),
    );
    const client = new FetchHttpClient();

    await client.request('GET', 'https://example.test/', {});

    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
  });

  it('wraps fetch network failures with the host and cause', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    const client = new FetchHttpClient();

    await expect(
      client.request('GET', 'https://api.example.test/calendar/v3/x', {}),
    ).rejects.toThrow('Network request to api.example.test failed: fetch failed');
  });

  it('wraps timeout aborts as an explicit timeout error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const timeout = new Error('The operation was aborted due to timeout');
        timeout.name = 'TimeoutError';
        throw timeout;
      }),
    );
    const client = new FetchHttpClient();

    await expect(client.request('GET', 'https://api.example.test/x', {})).rejects.toThrow(
      'Request to api.example.test timed out after 30s',
    );
  });
});
