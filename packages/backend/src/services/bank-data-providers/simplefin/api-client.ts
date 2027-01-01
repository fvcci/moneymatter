import { assertSafeOutboundUrl, isPublicIpAddress } from '@common/utils/url-guard';
import { t } from '@i18n/index';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  TooManyRequests,
  ValidationError,
} from '@js/errors';
import { logger } from '@js/utils/logger';
import { Sentry } from '@js/utils/sentry';
import axios, { type AxiosBasicCredentials, type AxiosRequestConfig } from 'axios';
import { promises as dns } from 'node:dns';

import { SimplefinAccountSet, SimplefinGetAccountsParams } from './types';

// The bridge answers a full /accounts call only after polling every institution, which can exceed 30s.
const ACCOUNTS_REQUEST_TIMEOUT_MS = 300_000;
const MAX_ACCOUNT_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const CLAIM_REQUEST_TIMEOUT_MS = 30_000;

/** Protocol version we request — v2 gives structured `errlist` + `connections`. */
const SIMPLEFIN_PROTOCOL_VERSION = 2;

/** Convert a JS Date to the UNIX epoch SECONDS that SimpleFIN expects. */
const toEpochSeconds = (date: Date): number => Math.floor(date.getTime() / 1000);

const redirectFailure = () =>
  new ServiceUnavailableError({ message: 'SimpleFIN could not complete the account redirect. Try again later.' });

async function accountTransport({
  target,
  redirected,
}: {
  target: URL;
  redirected: boolean;
}): Promise<AxiosRequestConfig> {
  await assertSafeOutboundUrl({ url: target.href });
  if (!redirected) return {};

  // Redirects are server-controlled, including on self-hosted installs where the guard is bypassed.
  // Pin the socket to the public addresses we checked so DNS cannot change them on connect.
  if (target.protocol !== 'https:' || target.username || target.password) throw redirectFailure();
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const addresses = await dns.lookup(host, { all: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicIpAddress({ ip: address }))) {
    throw redirectFailure();
  }
  // A pooled socket would skip this lookup and could point at a different address.
  return { proxy: false, httpsAgent: false, lookup: async () => [addresses] };
}

/**
 * SimpleFIN Bridge API client.
 *
 * Handles HTTP communication with a SimpleFIN server. The Access URL carries
 * HTTP Basic credentials inline (`https://<user>:<pass>@host/path`); we strip
 * them into an axios `auth` config so they never appear in a logged URL.
 *
 * Protocol reference: https://www.simplefin.org/protocol.html
 */
export class SimplefinApiClient {
  private readonly auth: AxiosBasicCredentials;
  private readonly baseURL: string;

  constructor(accessUrl: string) {
    let parsed: URL;
    try {
      parsed = new URL(accessUrl);
    } catch {
      throw new ValidationError({ message: t({ key: 'bankDataProviders.simplefin.invalidAccessUrl' }) });
    }

    const username = decodeURIComponent(parsed.username);
    const password = decodeURIComponent(parsed.password);

    // Rebuild the base URL without the embedded credentials.
    parsed.username = '';
    parsed.password = '';
    this.baseURL = parsed.toString().replace(/\/+$/, '');

    this.auth = { username, password };
  }

  /**
   * Exchange a one-time setup token for a long-lived Access URL.
   *
   * The token is a base64-encoded claim URL; POSTing to it returns the Access
   * URL as a plain-text body. The token is single-use — a second claim fails.
   */
  static async claimAccessUrl(setupToken: string): Promise<string> {
    let claimUrl: string;
    try {
      claimUrl = Buffer.from(setupToken, 'base64').toString('utf-8').trim();
    } catch {
      throw new ValidationError({ message: t({ key: 'bankDataProviders.simplefin.invalidSetupToken' }) });
    }

    if (!/^https?:\/\//i.test(claimUrl)) {
      throw new ValidationError({ message: t({ key: 'bankDataProviders.simplefin.invalidSetupToken' }) });
    }

    await assertSafeOutboundUrl({ url: claimUrl });

    try {
      // SimpleFIN requires an empty body with explicit zero Content-Length.
      const response = await axios.post(claimUrl, null, {
        headers: { 'Content-Length': 0 },
        timeout: CLAIM_REQUEST_TIMEOUT_MS,
        responseType: 'text',
        maxRedirects: 0,
      });
      const accessUrl = String(response.data).trim();

      if (!/^https?:\/\//i.test(accessUrl)) {
        throw new ValidationError({ message: t({ key: 'bankDataProviders.simplefin.claimFailed' }) });
      }

      return accessUrl;
    } catch (error) {
      if (error instanceof ValidationError) throw error;
      if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        logger.info(`[SimplefinApiClient] claimAccessUrl failed: status=${status}`);
        // 403 is the protocol's signal that the token is nonexistent or already
        // claimed — the genuine "bad token" case.
        if (status === 403) {
          throw new ForbiddenError({ message: t({ key: 'bankDataProviders.simplefin.invalidSetupToken' }) });
        }
        // 429: the bridge is rate-limiting the claim. The token is likely fine —
        // don't tell the user it's invalid (it's single-use, they'd waste it).
        if (status === 429) {
          throw new TooManyRequests({ message: t({ key: 'bankDataProviders.simplefin.rateLimited' }) });
        }
        // Other 4xx (e.g. malformed request) — a client problem, but not an
        // "invalid token". 5xx / network errors fall through and propagate.
        if (status && status >= 400 && status < 500) {
          throw new BadRequestError({
            message: t({
              key: 'bankDataProviders.apiError',
              variables: { provider: 'SimpleFIN', message: error.message },
            }),
          });
        }
      }
      throw error;
    }
  }

  /**
   * Returns false only for a gen.auth errlist entry, the one code meaning our Access URL is rejected.
   * con.auth is scoped to one institution and leaves the credentials valid.
   * Other failures propagate so 5xx and network errors stay distinguishable from bad credentials.
   */
  async testConnection(): Promise<boolean> {
    const accountSet = await this.getAccounts({ balancesOnly: true });
    return !(accountSet.errlist ?? []).some((entry) => entry.code === 'gen.auth');
  }

  /**
   * GET /accounts — account info and (optionally) transactions for a window.
   */
  async getAccounts(params: SimplefinGetAccountsParams = {}): Promise<SimplefinAccountSet> {
    // `version=2` is required by the bridge for the structured-error / connection
    // response shape; without it the server may fall back to the v1 schema.
    const query: Record<string, string | number> = { version: SIMPLEFIN_PROTOCOL_VERSION };

    if (params.startDate) query['start-date'] = toEpochSeconds(params.startDate);
    if (params.endDate) query['end-date'] = toEpochSeconds(params.endDate);
    if (params.accountId) query['account'] = params.accountId;
    if (params.balancesOnly) query['balances-only'] = 1;

    const initial = new URL(axios.getUri({ baseURL: this.baseURL, url: '/accounts', params: query }));
    const signal = AbortSignal.timeout(ACCOUNTS_REQUEST_TIMEOUT_MS);
    // DNS validation does not accept an AbortSignal. Bound it by the same deadline as the HTTP requests.
    const deadline = new Promise<never>((_, reject) => {
      signal.addEventListener(
        'abort',
        () => reject(new ServiceUnavailableError({ message: t({ key: 'bankDataProviders.simplefinUnreachable' }) })),
        { once: true },
      );
    });
    let target = initial;
    let redirectStatus: number | undefined;
    for (let hop = 0; ; hop++) {
      try {
        const transport = await Promise.race([accountTransport({ target, redirected: hop > 0 }), deadline]);
        if (redirectStatus) {
          logger.info(`[SimplefinApiClient] Following account redirect: status=${redirectStatus} host=${target.host}`);
        }
        // The redirect path and query can be signed. Keep them out of HTTP spans and breadcrumbs.
        const response = await Sentry.suppressTracing(() =>
          axios.get<SimplefinAccountSet>(target.href, {
            ...transport,
            auth: target.origin === initial.origin ? this.auth : undefined,
            signal,
            maxRedirects: 0,
            validateStatus: (status) => status >= 200 && status < 400,
          }),
        );
        if (response.status < 300) {
          if (
            hop &&
            (!Array.isArray(response.data?.accounts) ||
              response.data.errlist?.some((entry) => entry.code === 'gen.auth'))
          ) {
            throw redirectFailure();
          }
          return response.data;
        }

        const location = response.headers.location;
        if (!REDIRECT_STATUSES.has(response.status) || !location?.trim() || hop >= MAX_ACCOUNT_REDIRECTS) {
          throw redirectFailure();
        }
        const next = URL.parse(location, target.href);
        if (!next) throw redirectFailure();
        target = next;
        redirectStatus = response.status;
      } catch (error) {
        // A redirected endpoint rejecting the request does not invalidate the stored Access URL.
        if (hop && !(axios.isAxiosError(error) && error.response?.status === 429)) throw redirectFailure();
        this.handleApiError(error, 'getAccounts');
      }
    }
  }

  /**
   * Map raw axios errors to typed application errors. Does not log here so
   * callers handling errors gracefully don't generate duplicate Sentry events.
   */
  private handleApiError(error: unknown, method: string): never {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status;

      logger.info(`[SimplefinApiClient] ${method} failed: status=${status} code=${error.code}`);

      // The Access URL host is user-supplied, so the client message stays fixed:
      // axios text would reveal which internal hosts resolve or refuse connections.
      if (!status || status >= 500) {
        throw new ServiceUnavailableError({ message: t({ key: 'bankDataProviders.simplefinUnreachable' }) });
      }

      if (status === 401 || status === 403) {
        throw new ForbiddenError({ message: t({ key: 'bankDataProviders.simplefin.invalidAccessUrl' }) });
      } else if (status === 429) {
        // Rate-limited (the bridge disables tokens for excessive requests).
        // Distinct from auth so the connection is NOT deactivated for a
        // transient throttle — see SimplefinProvider.isAuthError.
        throw new TooManyRequests({ message: t({ key: 'bankDataProviders.simplefin.rateLimited' }) });
      } else if (status === 404) {
        throw new NotFoundError({ message: t({ key: 'bankDataProviders.simplefin.accountNotFound' }) });
      } else if (status >= 400) {
        throw new BadRequestError({
          message: t({
            key: 'bankDataProviders.apiError',
            variables: { provider: 'SimpleFIN', message: error.message },
          }),
        });
      }
    }

    throw error;
  }
}
