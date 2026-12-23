import { inbox } from '../lib/app';
import { demoMode } from '../lib/demo';

const showInbox = inbox.route();

/** Development only: read the invite emails, and the secrets in their links, without an SMTP account. */
export async function GET() {
  return demoMode() ? showInbox() : new Response('Not Found', { status: 404 });
}
