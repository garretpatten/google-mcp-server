import { describe, expect, it } from 'vitest';
import { CREDENTIALS, MockHttpClient } from './helpers.js';
import { GoogleAuthClient } from '../src/google-auth.js';
import { GoogleCalendarClient } from '../src/google-calendar.js';
import { describeApiError, GoogleApiError, MAX_PAGINATION_PAGES } from '../src/google-api.js';

function makeClient(http: MockHttpClient): GoogleCalendarClient {
  return new GoogleCalendarClient(http, new GoogleAuthClient(http, CREDENTIALS));
}

describe('describeApiError', () => {
  it('extracts nested error messages from JSON bodies', () => {
    expect(describeApiError(403, '{"error":{"message":"Calendar API has not been enabled"}}')).toBe(
      'Google API error (HTTP 403): Calendar API has not been enabled',
    );
  });

  it('extracts string error fields', () => {
    expect(describeApiError(400, '{"error":"invalid_grant"}')).toBe(
      'Google API error (HTTP 400): invalid_grant',
    );
  });

  it('falls back to a truncated copy of non-JSON bodies', () => {
    // 200-char truncation includes the leading '<html>' tag.
    const message = describeApiError(502, `<html>${'x'.repeat(250)}</html>`);

    expect(message).toContain('Google API error (HTTP 502)');
    expect(message).toContain(`<html>${'x'.repeat(194)}`);
    expect(message).not.toContain('x'.repeat(195));
  });

  it('falls back to the status code when the body is empty', () => {
    expect(describeApiError(500, '')).toBe('Google API error (HTTP 500): HTTP 500');
  });
});

describe('non-JSON API responses', () => {
  it('rejects non-JSON bodies on reads', async () => {
    const http = new MockHttpClient({ answerTokenRequests: true });
    http.respond(200, '<html>Maintenance</html>');
    http.respond(200, '<html>Maintenance</html>');
    const client = makeClient(http);

    await expect(client.getEvent('primary', 'e1')).rejects.toThrow(GoogleApiError);
    await expect(client.getEvent('primary', 'e1')).rejects.toThrow(
      'Google API returned invalid JSON',
    );
  });

  it('rejects non-JSON bodies on writes', async () => {
    const http = new MockHttpClient({ answerTokenRequests: true });
    http.respond(200, '<html>Maintenance</html>');
    const client = makeClient(http);

    await expect(
      client.createEvent({
        calendarId: 'primary',
        title: 'Dentist',
        start: '2026-03-01T09:00:00',
        end: '2026-03-01T10:00:00',
      }),
    ).rejects.toThrow('Google API returned invalid JSON for POST');
  });
});

describe('pagination guard', () => {
  it('refuses to loop when the API repeats the same page token', async () => {
    const http = new MockHttpClient({ answerTokenRequests: true });
    const page = { items: [{ id: 'e1' }], nextPageToken: 'same-token' };
    http.respond(200, page);
    http.respond(200, page);
    const client = makeClient(http);

    await expect(client.listEvents({ calendarId: 'primary' })).rejects.toThrow(
      "returned page token 'same-token' again",
    );
    // One token refresh plus exactly two pages: no third fetch was attempted.
    expect(http.requests).toHaveLength(3);
  });

  it('refuses to loop when page tokens cycle', async () => {
    const http = new MockHttpClient({ answerTokenRequests: true });
    http.respond(200, { items: [{ id: 'a' }], nextPageToken: 'token-a' });
    http.respond(200, { items: [{ id: 'b' }], nextPageToken: 'token-b' });
    http.respond(200, { items: [{ id: 'c' }], nextPageToken: 'token-a' });
    const client = makeClient(http);

    await expect(client.listEvents({ calendarId: 'primary' })).rejects.toThrow(
      "returned page token 'token-a' again",
    );
    expect(http.requests).toHaveLength(4);
  });

  it('caps pagination at 100 pages', () => {
    expect(MAX_PAGINATION_PAGES).toBe(100);
  });

  it('allows exactly the page limit when the last page has no next token', async () => {
    const http = new MockHttpClient({ answerTokenRequests: true });
    for (let i = 1; i <= MAX_PAGINATION_PAGES; i += 1) {
      const last = i === MAX_PAGINATION_PAGES;
      http.respond(200, {
        items: [{ id: `e${i}` }],
        ...(last ? {} : { nextPageToken: `token-${i}` }),
      });
    }
    const client = makeClient(http);

    const events = await client.listEvents({ calendarId: 'primary' });

    expect(events).toHaveLength(MAX_PAGINATION_PAGES);
    // One token refresh plus exactly the allowed number of pages.
    expect(http.requests).toHaveLength(MAX_PAGINATION_PAGES + 1);
  });

  it('fails loudly when pagination would exceed the page limit', async () => {
    const http = new MockHttpClient({ answerTokenRequests: true });
    for (let i = 1; i <= MAX_PAGINATION_PAGES + 1; i += 1) {
      http.respond(200, { items: [{ id: `e${i}` }], nextPageToken: `token-${i}` });
    }
    const client = makeClient(http);

    const failure = client.listEvents({ calendarId: 'primary' });
    await expect(failure).rejects.toBeInstanceOf(GoogleApiError);
    await expect(failure).rejects.toThrow('exceeded the limit of 100 pages');
    // One token refresh plus exactly 100 pages: page 101 was never fetched.
    expect(http.requests).toHaveLength(MAX_PAGINATION_PAGES + 1);
  });
});
