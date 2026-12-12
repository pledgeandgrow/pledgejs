import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderEmailPreviews } from '@pledgestack/kit';
import { describe, expect, it } from 'vitest';
import { emailTemplates as adminEmails } from '../templates/admin/app/lib/emails';
import { inviteEmail as portalInvite } from '../templates/portal/app/lib/emails';

const TEMPLATES = resolve(fileURLToPath(new URL('.', import.meta.url)), '../templates');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/** ROADMAP-2 goal 172: every email template the starters ship, rendered with its sample data. */
const STARTER_EMAILS = {
  'admin/invite': adminEmails.invite,
  'admin/notification': adminEmails.notification,
  'portal/invite': portalInvite,
};

describe('starter email templates (ROADMAP-2 goal 172)', () => {
  it('snapshot: every starter template rendered with its sample data', () => {
    const previews = renderEmailPreviews(STARTER_EMAILS);
    expect(previews.map((p) => p.name)).toEqual(Object.keys(STARTER_EMAILS));
    for (const p of previews) expect(p).toMatchSnapshot(p.name);
  });

  it('no starter defines an email outside the files covered above', () => {
    const defining = walk(TEMPLATES).filter((f) => readFileSync(f, 'utf8').includes('defineEmail<')).map((f) => relative(TEMPLATES, f).replace(/\\/g, '/'));
    expect(defining.sort()).toEqual(['admin/app/lib/emails.ts', 'portal/app/lib/emails.ts']);
  });
});
