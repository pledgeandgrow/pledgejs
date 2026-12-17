/**
 * `pledge egress`: the outbound hosts `pledge dev` saw the app reach that
 * `egress.allow` does not cover, as a proposed change for review.
 * `--write` adds them to `pledge.egress.json` (merged into `egress.allow` by
 * the config loader), so the approval is a one-file diff in the pull request.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';

/** Well-known services, to label a proposal (labels only: nothing is allowed automatically). */
const KNOWN_SERVICES: Array<[RegExp, string]> = [
  [/(^|\.)stripe\.com$/, 'Stripe'],
  [/(^|\.)paypal\.com$/, 'PayPal'],
  [/(^|\.)sendgrid\.(com|net)$/, 'SendGrid'],
  [/(^|\.)postmarkapp\.com$/, 'Postmark'],
  [/(^|\.)mailgun\.(net|org)$/, 'Mailgun'],
  [/(^|\.)resend\.com$/, 'Resend'],
  [/(^|\.)twilio\.com$/, 'Twilio'],
  [/(^|\.)amazonaws\.com$/, 'AWS'],
  [/(^|\.)googleapis\.com$/, 'Google APIs'],
  [/(^|\.)github\.com$/, 'GitHub'],
  [/(^|\.)slack\.com$/, 'Slack'],
  [/(^|\.)sentry\.io$/, 'Sentry'],
  [/(^|\.)upstash\.io$/, 'Upstash'],
  [/(^|\.)supabase\.(co|com)$/, 'Supabase'],
  [/(^|\.)neon\.tech$/, 'Neon'],
  [/(^|\.)anthropic\.com$/, 'Anthropic'],
  [/(^|\.)openai\.com$/, 'OpenAI'],
];

export function serviceLabel(host: string): string | undefined {
  const h = host.replace(/:\d+$/, '');
  return KNOWN_SERVICES.find(([re]) => re.test(h))?.[1];
}

export interface EgressProposal {
  host: string;
  service?: string;
  routes: string[];
  count: number;
  lastSeen: string;
}

export async function egressProposals(config: PledgeConfig): Promise<EgressProposal[]> {
  const { readEgressLearned, egressDecision, hostAllowed } = await import('pledgestack-server');
  const allow = egressDecision({ capabilities: [], egress: config.egress, unsafe: config.unsafe }).allow;
  return readEgressLearned(config.rootDir).hosts
    .filter((e) => {
      const [h, p] = e.host.split(/:(?=\d+$)/);
      return !hostAllowed(h, p, allow);
    })
    .map((e) => ({ host: e.host, ...(serviceLabel(e.host) ? { service: serviceLabel(e.host) } : {}), routes: e.routes, count: e.count, lastSeen: e.lastSeen }));
}

export async function egressCommand(config: PledgeConfig, opts: { write?: boolean; json?: boolean } = {}): Promise<number> {
  const { EGRESS_ALLOW_FILE } = await import('pledgestack-server');
  const proposals = await egressProposals(config);
  if (opts.json) {
    console.log(JSON.stringify({ schema: 'pledge-egress-proposal/v1', proposals }, null, 2));
    return 0;
  }
  if (!proposals.length) {
    console.log('  ✓ Every host `pledge dev` saw the app reach is already in egress.allow.');
    return 0;
  }
  console.log(`\n  Outbound hosts seen in \`pledge dev\` that egress.allow does not cover (${proposals.length}):\n`);
  for (const p of proposals) {
    console.log(`    + ${p.host}${p.service ? `  (${p.service})` : ''}`);
    console.log(`        ${p.routes.length ? `from ${p.routes.join(', ')}` : 'outside a request (startup, a job or a package)'}; ${p.count} connection(s), last ${p.lastSeen.slice(0, 19)}Z`);
  }
  if (!opts.write) {
    console.log(`\n  Review them, then \`pledge egress --write\` adds them to ${EGRESS_ALLOW_FILE} for the pull request.\n`);
    return 0;
  }
  const path = join(config.rootDir, EGRESS_ALLOW_FILE);
  const doc = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { allow?: string[] }) : {};
  const allow = [...new Set([...(doc.allow ?? []), ...proposals.map((p) => p.host)])].sort();
  writeFileSync(path, `${JSON.stringify({ ...doc, allow }, null, 2)}\n`);
  console.log(`\n  ✓ Added ${proposals.length} host(s) to ${EGRESS_ALLOW_FILE}. Commit it: the diff is the approval.\n`);
  return 0;
}
