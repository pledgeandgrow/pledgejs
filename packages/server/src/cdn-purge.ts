import type { CdnConfig } from 'pledgestack-shared';

/** Purge options — same shape as PledgeConfig['cdn'], minus `paths` (passed separately as `urls`). */
export type CdnPurgeOptions = Omit<CdnConfig, 'paths'>;

/**
 * SECURITY-100 I-90: provider API endpoints are compile-time constants —
 * a forged config can't redirect credentials to an attacker host. The
 * remaining forgeable inputs are `zoneId`/`serviceId` (interpolated into the
 * request path) and `urls` (request body / query). Identifiers are bounded
 * to the provider ID charset so path/query injection can't reach a
 * different endpoint; the token must be non-empty so a misconfigured
 * `Bearer undefined` can't be sent; and control characters are rejected in
 * purge targets.
 */
const PROVIDER_ID = /^[A-Za-z0-9_-]{1,64}$/;
// eslint-disable-next-line no-control-regex -- intentional: CR/LF/CTL rejection
const HAS_CTL = /[\x00-\x1f\x7f]/;

function requireToken(token: string | undefined, provider: string): asserts token is string {
  if (!token) throw new Error(`${provider} purge requires a token — refusing to send unauthenticated credentials`);
}

function requireProviderId(id: string | undefined, label: string, provider: string): asserts id is string {
  if (!id || !PROVIDER_ID.test(id)) {
    throw new Error(`${provider} ${label} must be a 1–64 char alphanumeric id — got ${JSON.stringify(id)}`);
  }
}

function requirePurgeTargets(urls: string[]): void {
  if (urls.length === 0) throw new Error('purge requires at least one target');
  for (const u of urls) {
    if (!u || HAS_CTL.test(u) || u.length > 2048) {
      throw new Error(`purge target must be a <2048-char string without control characters — got ${JSON.stringify(u)}`);
    }
  }
}

export async function purgeCache(
  urls: string[],
  options: CdnPurgeOptions,
): Promise<{ success: boolean; purged: number; errors?: string[] }> {
  const { provider, token } = options;
  const errors: string[] = [];

  try {
    requirePurgeTargets(urls);
    requireToken(token, provider);
    // The endpoint allowlist is the hardcoded per-provider API host below —
    // a configurable endpoint would let a forged config exfiltrate the token
    // to an attacker-controlled host, so `endpoint` is refused outright.
    if (options.endpoint) {
      throw new Error('custom purge endpoints are not supported — credentials are only sent to the provider API');
    }
    switch (provider) {
      case 'cloudflare':
        return await purgeCloudflare(urls, options);
      case 'fastly':
        return await purgeFastly(urls, options);
      case 'vercel':
        return await purgeVercel(urls, token);
      case 'netlify':
        return await purgeNetlify(urls, token);
      default:
        return { success: false, purged: 0, errors: [`Unknown provider: ${provider}`] };
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    return { success: false, purged: 0, errors };
  }
}

async function purgeCloudflare(urls: string[], options: CdnPurgeOptions): Promise<{ success: boolean; purged: number }> {
  const { token, zoneId } = options;
  requireProviderId(zoneId, 'zoneId', 'Cloudflare');

  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: fixed api.cloudflare.com origin; zoneId is checked by requireProviderId above
  const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ files: urls }),
  });

  return { success: res.ok, purged: res.ok ? urls.length : 0 };
}

async function purgeFastly(urls: string[], options: CdnPurgeOptions): Promise<{ success: boolean; purged: number }> {
  const { token, zoneId: serviceId } = options;
  requireProviderId(serviceId, 'serviceId', 'Fastly');

  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: fixed provider API origin; ids are checked by requireProviderId above
  const res = await fetch(`https://api.fastly.com/service/${serviceId}/purge`, {
    method: 'POST',
    headers: {
      'Fastly-Key': token,
      'Accept': 'application/json',
    },
    body: JSON.stringify({ surrogates: urls }),
  });

  return { success: res.ok, purged: res.ok ? urls.length : 0 };
}

async function purgeVercel(urls: string[], token: string): Promise<{ success: boolean; purged: number }> {
  for (const url of urls) {
    // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: fixed api.vercel.com origin; the purged URL is encodeURIComponent-ed into the query
    await fetch(`https://api.vercel.com/v2/deploys?url=${encodeURIComponent(url)}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token}` },
    });
  }
  return { success: true, purged: urls.length };
}

async function purgeNetlify(urls: string[], token: string): Promise<{ success: boolean; purged: number }> {
  const res = await fetch('https://api.netlify.com/api/v1/purge', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ paths: urls }),
  });

  return { success: res.ok, purged: res.ok ? urls.length : 0 };
}
