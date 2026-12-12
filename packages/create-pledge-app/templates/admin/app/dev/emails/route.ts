import { emailPreviewRoute } from '@pledgestack/kit';
import { emailTemplates } from '../../lib/emails';

/** Every email template rendered with its sample data. Development only (404 in production). */
export const GET = emailPreviewRoute(emailTemplates, { basePath: '/dev/emails' });
