export interface HttpResult {
  statusCode: number;
  body: string;
}

export interface HttpClient {
  request(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<HttpResult>;
}

export class FetchHttpClient implements HttpClient {
  async request(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<HttpResult> {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      // Raw fetch failures surface as "TypeError: fetch failed"; rethrow with
      // the host and the failure mode so callers (and the LLM) can act on it.
      const host = describeHost(url);
      if (
        error instanceof Error &&
        (error.name === 'TimeoutError' || error.name === 'AbortError')
      ) {
        throw new Error(`Request to ${host} timed out after 30s`);
      }
      const cause = error instanceof Error ? error.message : String(error);
      throw new Error(`Network request to ${host} failed: ${cause}`);
    }
    const text = await response.text();
    return { statusCode: response.status, body: text };
  }
}

function describeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
