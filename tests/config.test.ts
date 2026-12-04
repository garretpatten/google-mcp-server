import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCredentials, loadEnv } from '../src/config.js';

const CREDENTIAL_KEYS = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REFRESH_TOKEN',
] as const;

describe('loadCredentials', () => {
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = Object.fromEntries(CREDENTIAL_KEYS.map((key) => [key, process.env[key]]));
    for (const key of CREDENTIAL_KEYS) {
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it('resolves credentials from the environment', () => {
    process.env.GOOGLE_CLIENT_ID = 'client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'client-secret';
    process.env.GOOGLE_REFRESH_TOKEN = 'refresh-token';

    expect(loadCredentials()).toEqual({
      clientId: 'client-id',
      clientSecret: 'client-secret',
      refreshToken: 'refresh-token',
    });
  });

  it('throws a descriptive error when a variable is missing', () => {
    process.env.GOOGLE_CLIENT_ID = 'client-id';

    expect(loadCredentials).toThrow('Google OAuth credentials are not configured');
    expect(loadCredentials).toThrow('GOOGLE_REFRESH_TOKEN');
  });
});

describe('loadEnv', () => {
  const dir = mkdtempSync(join(tmpdir(), 'google-mcp-server-config-'));
  const probe = 'GOOGLE_MCP_CONFIG_PROBE';

  beforeAll(() => {
    delete process.env[`${probe}_FILE_ONLY`];
    delete process.env[`${probe}_PRESET`];
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env[`${probe}_FILE_ONLY`];
    delete process.env[`${probe}_PRESET`];
  });

  it('loads variables without overriding already-set ones', () => {
    const envFile = join(dir, 'loaded.env');
    writeFileSync(envFile, `${probe}_PRESET=from-file\n${probe}_FILE_ONLY=from-file\n`);
    process.env[`${probe}_PRESET`] = 'preset';

    loadEnv(envFile);

    expect(process.env[`${probe}_PRESET`]).toBe('preset');
    expect(process.env[`${probe}_FILE_ONLY`]).toBe('from-file');
    delete process.env[`${probe}_PRESET`];
    delete process.env[`${probe}_FILE_ONLY`];
  });

  it('returns silently when the file does not exist', () => {
    expect(() => loadEnv(join(dir, 'missing.env'))).not.toThrow();
  });

  it('warns but does not throw when the file cannot be read', () => {
    const envFile = join(dir, 'unreadable.env');
    writeFileSync(envFile, `${probe}_FILE_ONLY=from-file\n`);
    chmodSync(envFile, 0o000);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    expect(() => loadEnv(envFile)).not.toThrow();
    expect(String(stderr.mock.calls[0]?.[0])).toContain('failed to load');
    expect(process.env[`${probe}_FILE_ONLY`]).toBeUndefined();

    vi.restoreAllMocks();
  });
});
