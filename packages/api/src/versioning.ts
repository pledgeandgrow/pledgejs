import { rawRequest } from 'pledgestack-shared';
export interface VersionOptions {
  /** Current API version (e.g. 'v1') */
  current: string;
  /** Supported versions */
  supported: string[];
  /** Sunset date for deprecated versions (ISO string) */
  sunset?: Record<string, string>;
  /** Header name for version (default: 'X-API-Version') */
  header?: string;
  /**
   * SECURITY-100 E-46: when true, deprecated-but-supported versions are
   * rejected outright (middleware returns { blocked: true }) — the pre-
   * removal enforcement step. Either way, first use of each deprecated
   * version logs a warn once so drift is visible in logs.
   */
  blockDeprecated?: boolean;
}

export function apiVersion(options: VersionOptions): {
  middleware: (req: { headers: Record<string, string> }) => { version: string; deprecated: boolean; blocked?: boolean; sunset?: string } | null;
  isSupported: (version: string) => boolean;
  isDeprecated: (version: string) => boolean;
  isCurrent: (version: string) => boolean;
} {
  const { current, supported, sunset = {}, header = 'X-API-Version', blockDeprecated = false } = options;
  const warned = new Set<string>();

  return {
    middleware(req) {
      const { headers } = rawRequest(req);
      const version = headers[header.toLowerCase()] ?? headers[header] ?? current;
      if (!supported.includes(version)) return null;
      const deprecated = version !== current;
      if (deprecated && !warned.has(version)) {
        warned.add(version);
        console.warn(
          `[pledgestack/api] deprecated API version "${version}" in use` +
            (sunset[version] ? ` (sunset ${sunset[version]})` : '') +
            (blockDeprecated ? ' — requests are being rejected' : ''),
        );
      }
      if (deprecated && blockDeprecated) {
        return { version, deprecated: true, blocked: true, sunset: sunset[version] };
      }
      return {
        version,
        deprecated,
        sunset: sunset[version],
      };
    },
    isSupported(version: string) {
      return supported.includes(version);
    },
    isDeprecated(version: string) {
      return supported.includes(version) && version !== current;
    },
    isCurrent(version: string) {
      return version === current;
    },
  };
}
