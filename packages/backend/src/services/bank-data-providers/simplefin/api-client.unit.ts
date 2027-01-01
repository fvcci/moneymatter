import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ForbiddenError, ServiceUnavailableError, TooManyRequests } from '@js/errors';
import { logger } from '@js/utils/logger';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { type LookupAddress, promises as dns } from 'node:dns';

import { SimplefinApiClient } from './api-client';

const server = setupServer();
const origin = 'https://bridge.example';
const accessUrl = 'https://user:password@bridge.example/simplefin';
const resolver: { lookup: (host: string, options: { all: true }) => Promise<LookupAddress[]> } = dns;

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
beforeEach(() => {
  jest.replaceProperty(process, 'env', { ...process.env, IS_SELF_HOST: 'false' });
  jest.spyOn(resolver, 'lookup').mockResolvedValue([{ address: '1.1.1.1', family: 4 }]);
});
afterEach(() => {
  server.resetHandlers();
  jest.restoreAllMocks();
});
afterAll(() => server.close());

describe('SimpleFIN account redirects', () => {
  it('follows a relative 307 with Basic auth and uses the new query exactly once', async () => {
    const requests: Array<{ url: string; auth: string | null }> = [];
    server.use(
      http.get('*', ({ request }) => {
        requests.push({ url: request.url, auth: request.headers.get('authorization') });
        return requests.length === 1
          ? new HttpResponse(null, { status: 307, headers: { Location: 'ready?cursor=abc' } })
          : HttpResponse.json({ accounts: [] });
      }),
    );

    await expect(new SimplefinApiClient(accessUrl).getAccounts({ balancesOnly: true })).resolves.toEqual({
      accounts: [],
    });
    const auth = 'Basic ' + Buffer.from('user:password').toString('base64');
    expect(requests).toEqual([
      { url: origin + '/simplefin/accounts?version=2&balances-only=1', auth },
      { url: origin + '/simplefin/ready?cursor=abc', auth },
    ]);
  });

  it.each(['https://result.example', 'https://bridge.example:8443'])(
    'does not send credentials or account parameters to %s',
    async (destination) => {
      const requests: Array<{ url: string; auth: string | null }> = [];
      const log = jest.spyOn(logger, 'info').mockImplementation(() => {});
      server.use(
        http.get('*', ({ request }) => {
          requests.push({ url: request.url, auth: request.headers.get('authorization') });
          if (requests.length === 1) {
            return new HttpResponse(null, { status: 302, headers: { Location: destination + '/opaque?key=hidden' } });
          }
          if (requests.length === 2) return new HttpResponse(null, { status: 301, headers: { Location: '?page=2' } });
          return HttpResponse.json({ accounts: [] });
        }),
      );
      await new SimplefinApiClient(accessUrl).getAccounts({ accountId: 'private' });
      expect(requests.slice(1)).toEqual([
        { url: destination + '/opaque?key=hidden', auth: null },
        { url: destination + '/opaque?page=2', auth: null },
      ]);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('status=302 host=' + new URL(destination).host));
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/password|opaque|hidden|private/);
    },
  );

  it.each([
    'http://bridge.example/insecure',
    'https://user:pass@bridge.example/',
    'file:///tmp/data',
    'https://[',
    '',
    'https://127.0.0.1/',
  ])('rejects a missing or unsafe Location "%s" before sending another request', async (location) => {
    let hits = 0;
    server.use(
      http.get('*', () => {
        hits++;
        return new HttpResponse(null, { status: 307, headers: location ? { location } : {} });
      }),
    );
    await expect(new SimplefinApiClient(accessUrl).getAccounts()).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(hits).toBe(1);
  });

  it('rejects a private DNS answer even on a self-hosted server', async () => {
    process.env.IS_SELF_HOST = 'true';
    let hits = 0;
    server.use(
      http.get('*', () => {
        hits++;
        jest.mocked(resolver.lookup).mockResolvedValue([{ address: '10.1.2.3', family: 4 }]);
        return new HttpResponse(null, { status: 307, headers: { location: '//internal.example/path' } });
      }),
    );
    await expect(new SimplefinApiClient(accessUrl).getAccounts()).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(hits).toBe(1);
  });

  it('stops a loop after five redirects', async () => {
    let hits = 0;
    server.use(
      http.get('*', () => {
        hits++;
        return new HttpResponse(null, { status: 308, headers: { location: '/loop' } });
      }),
    );
    await expect(new SimplefinApiClient(accessUrl).getAccounts()).rejects.toThrow(/redirect/i);
    expect(hits).toBe(6);
  });

  it.each([401, 403, 200])('does not blame the Access URL for a redirected auth error (%i)', async (status) => {
    server.use(
      http.get(
        origin + '/simplefin/accounts',
        () => new HttpResponse(null, { status: 303, headers: { location: 'https://result.example/ready' } }),
      ),
      http.get('https://result.example/ready', () =>
        HttpResponse.json({ accounts: [], errlist: [{ code: 'gen.auth' }] }, { status }),
      ),
    );
    await expect(new SimplefinApiClient(accessUrl).getAccounts()).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it.each([
    { status: 403, error: ForbiddenError },
    { status: 429, error: TooManyRequests },
  ])('keeps the original mapping for direct $status responses', async ({ status, error }) => {
    server.use(http.get('*', () => new HttpResponse(null, { status })));
    await expect(new SimplefinApiClient(accessUrl).getAccounts()).rejects.toBeInstanceOf(error);
  });

  it('uses the original five-minute deadline while validating the next destination', async () => {
    const deadline = new AbortController();
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    let hits = 0;
    server.use(
      http.get('*', () => {
        hits++;
        jest.mocked(resolver.lookup).mockImplementationOnce(() => {
          deadline.abort();
          return new Promise(() => {});
        });
        return new HttpResponse(null, { status: 307, headers: { location: '/later' } });
      }),
    );
    await expect(new SimplefinApiClient(accessUrl).getAccounts()).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(timeout).toHaveBeenCalledWith(300_000);
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(hits).toBe(1);
  });
});
