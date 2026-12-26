import { countryAllowed, namedCountries, type PledgeConfig } from 'pledgestack-shared';
import { errorPage } from './error-page';

export interface CountryRefusal {
  status: 403;
  headers: Record<string, string>;
  body: string;
}

/**
 * `geoRestriction`: whether a visitor's country lets them in. Call the result
 * with the request's headers, and whether they come from a peer trusted to
 * name the country: the visitor can send the same headers. Returns the
 * refusal, or null to go on.
 */
export function createCountryGate(config: PledgeConfig): (header: (name: string) => string | null | undefined, trusted: boolean) => CountryRefusal | null {
  const settings = config.geoRestriction;
  if (!settings) return () => null;
  let warned = false;
  return (header, trusted) => {
    const countries = trusted ? namedCountries(header, settings) : [];
    if (countries.length === 0 && !warned) {
      warned = true;
      console.warn(
        `[pledgestack] geoRestriction: a request ${trusted ? 'names no country' : 'came from a peer that trustedProxies does not trust, so its country header is not read'}. ` +
          `Such requests are ${settings.mode === 'allow' ? 'refused' : 'let in'}. Your CDN or proxy must send the country in a header (countryHeader), and trustedProxies must list its address. This warning appears once.`,
      );
    }
    if (countryAllowed(countries, settings)) return null;
    const message = settings.blockMessage ?? 'Access restricted in your region';
    const html = (header('accept') ?? '').includes('text/html');
    return {
      status: 403,
      headers: {
        'Content-Type': html ? 'text/html; charset=utf-8' : 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
      body: html ? errorPage(false, 403, 'Not available', message, '', undefined, false) : JSON.stringify({ error: message }),
    };
  };
}
