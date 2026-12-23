/** Checks a site needs to pass before it goes public, and the end of life of the Node version. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isPlaceholderSecurityTxt, type PledgeConfig } from 'pledgestack-shared';
import type { Diagnostic } from './doctor';

/** The last day each Node line gets security fixes (github.com/nodejs/release). */
const NODE_ENDS: Record<number, string> = { 18: '2025-04-30', 19: '2023-06-01', 20: '2026-04-30', 21: '2024-06-01', 22: '2027-04-30', 23: '2025-06-01', 24: '2028-04-30', 25: '2026-06-01' };

export function checkNodeVersion(diags: Diagnostic[], version = process.versions.node, today = new Date()): void {
  const ends = NODE_ENDS[Number(version.split('.')[0])];
  if (!ends) {
    diags.push({ level: 'ok', category: 'Node', message: `Node ${version}` });
    return;
  }
  const days = Math.floor((Date.parse(ends) - today.getTime()) / 86_400_000);
  if (days < 0) {
    diags.push({ level: 'warning', category: 'Node', message: `Node ${version} stopped getting security fixes on ${ends}`, fix: 'Install the current LTS release from nodejs.org, and use it in your Dockerfile and CI' });
  } else if (days < 90) {
    diags.push({ level: 'info', category: 'Node', message: `Node ${version} gets security fixes until ${ends}: plan the move to the next LTS release` });
  } else diags.push({ level: 'ok', category: 'Node', message: `Node ${version} (security fixes until ${ends})` });
}

export function checkLaunch(config: PledgeConfig, diags: Diagnostic[]): void {
  const category = 'Launch';
  const inPublic = (...names: string[]) => names.some((name) => existsSync(join(config.rootDir, config.publicDir, name)));
  const inApp = (...names: string[]) => names.some((name) => existsSync(join(config.rootDir, config.appDir, name)));
  const missing = (message: string, fix: string, level: Diagnostic['level'] = 'warning') => diags.push({ level, category, message, fix });

  if (!config.siteUrl) missing('siteUrl is not set: no sitemap, no feeds, and share images without an address', 'Set siteUrl to the https address people will use, in pledge.config.ts');
  else {
    const url = new URL(config.siteUrl);
    if (/^(?:localhost|127\.|\[::1\]|.*\.(?:local|test|example|invalid)$|example\.(?:com|org|net)$)/.test(url.hostname)) missing(`siteUrl is ${config.siteUrl}, which is not a public address`, 'Set the address people will use');
    else if (url.protocol !== 'https:' && !url.hostname.endsWith('.onion')) missing(`siteUrl is ${config.siteUrl}: secure cookies and HSTS need https`, 'Use the https address');
    else diags.push({ level: 'ok', category, message: `Public address: ${config.siteUrl}` });
  }
  if (config.indexable === false) missing('indexable is false: search engines are told to leave the site out', 'Remove it when the site goes public', 'info');
  if (!inPublic('favicon.ico', 'favicon.svg', 'favicon.png', 'icon.svg', 'icon.png')) missing('No favicon: every browser asks for one', `Put favicon.svg or favicon.ico in ${config.publicDir}/`);
  if (!inApp('not-found.tsx', 'not-found.jsx', 'not-found.js')) missing('No page for addresses that do not exist: visitors get the plain built-in one', `Add ${config.appDir}/not-found.tsx`, 'info');
  if (!inApp('global-error.tsx', 'global-error.jsx', 'global-error.js')) missing('No page for failures of the whole app: visitors get the plain built-in one', `Add ${config.appDir}/global-error.tsx`, 'info');
  const contact = join(config.rootDir, config.publicDir, '.well-known', 'security.txt');
  if (!existsSync(contact)) missing('No security contact: people who find a hole cannot tell you', `Add ${config.publicDir}/.well-known/security.txt (securitytxt.org)`, 'info');
  else {
    const text = readFileSync(contact, 'utf8');
    const expires = /^Expires:\s*(\S+)/im.exec(text)?.[1];
    if (isPlaceholderSecurityTxt(text)) missing('security.txt still has the example contact, so it is not published', 'Put your own address in it');
    else if (!expires || Number.isNaN(Date.parse(expires))) missing('security.txt has no valid Expires line, which the format requires', 'Add e.g. "Expires: 2027-12-31T00:00:00Z"');
    else if (Date.parse(expires) < Date.now()) missing(`security.txt expired on ${expires}: tools ignore it`, 'Check the contact and move the date');
    else diags.push({ level: 'ok', category, message: 'security.txt is in date' });
  }
}
