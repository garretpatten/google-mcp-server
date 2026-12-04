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
});
