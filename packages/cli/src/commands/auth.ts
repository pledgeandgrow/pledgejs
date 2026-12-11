/**
 * pledge auth — Auth/session maintenance commands.
 *
 * `pledge auth rotate-secret` (SECURITY-100 C-25): generates a fresh
 * 256-bit session secret and prints the zero-downtime rotation recipe —
 * the retired secret moves to `PLEDGE_SESSION_PREVIOUS_SECRETS` so
 * already-issued sessions keep verifying until they expire.
 */

import { randomBytes } from 'node:crypto';

export function rotateSecret(): string {
  return randomBytes(32).toString('hex');
}

export async function authCommand(opts: { subcommand?: string }): Promise<void> {
  const sub = opts.subcommand ?? 'help';
  if (sub === 'rotate-secret') {
    const secret = rotateSecret();
    console.log(`
  New session secret (256-bit, random):

    ${secret}

  Rotation recipe — zero downtime:

    1. Keep the CURRENT secret as a retired secret:

         PLEDGE_SESSION_PREVIOUS_SECRETS=<current secret>

       (comma-separated if retiring more than one; append, don't replace)

    2. Set the new secret:

         PLEDGE_SESSION_SECRET=${secret}

    3. Redeploy. Sessions signed by the retired secret keep verifying
       until they expire; new sessions are signed with the new secret.
       Encrypted sessions (session.encrypt) decrypt under retired
       secrets the same way.

    4. After the session TTL has passed (default 7 days), remove the
       retired entry from PLEDGE_SESSION_PREVIOUS_SECRETS.

  Do not commit secrets to the repo — put them in your deploy env.
`);
    return;
  }
  console.log(`
  pledge auth <subcommand>

  Subcommands:
    rotate-secret   Generate a fresh session secret + rotation recipe
`);
}
