import type { GeoRestrictionSettings } from './config';

/** Headers in which Cloudflare, Vercel and CloudFront name the visitor's country. */
const COUNTRY_HEADERS = ['cf-ipcountry', 'x-vercel-ip-country', 'cloudfront-viewer-country', 'x-cloudflare-ipcountry'];

/** The countries a request's headers name, in upper case. `countryHeader` in the settings is then the only header read. */
export function namedCountries(header: (name: string) => string | null | undefined, settings?: Pick<GeoRestrictionSettings, 'countryHeader'>): string[] {
  const names = settings?.countryHeader ? [settings.countryHeader.toLowerCase()] : COUNTRY_HEADERS;
  const found = names.flatMap((name) => (header(name) ?? '').split(',')).map((c) => c.trim().toUpperCase()).filter(Boolean);
  return [...new Set(found)];
}

/**
 * Whether `geoRestriction` lets a request in. With no country named, `allow`
 * refuses and `block` lets in. With several (a visitor added a header of their
 * own to the proxy's), every one of them must be welcome.
 */
export function countryAllowed(countries: readonly string[], settings: GeoRestrictionSettings): boolean {
  const listed = new Set(settings.countries.map((c) => c.toUpperCase()));
  return settings.mode === 'block'
    ? !countries.some((c) => listed.has(c))
    : countries.length > 0 && countries.every((c) => listed.has(c));
}
