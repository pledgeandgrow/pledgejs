import { emailPreviewRoute } from 'pledgestack/kit';
import { demoMode } from '../../lib/demo';
import { emailTemplates } from '../../lib/emails';

const showPreview = emailPreviewRoute(emailTemplates, { basePath: '/dev/emails' });

/** Every email template rendered with its sample data. Development only. */
export async function GET(request: Request) {
  return demoMode() ? showPreview(request) : new Response('Not Found', { status: 404 });
}
