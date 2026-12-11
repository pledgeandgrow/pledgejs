import { inbox } from '../lib/app';

/** Development inbox (404 in production): see invite emails without an SMTP account. */
export const GET = inbox.route();
