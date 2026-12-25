import { CSRF_FIELD, defineSchema, f, HttpError, httpErrorResponse, verifyCsrf } from 'pledgestack/kit';
import { notifications, requireContext } from '../../../lib/app';
import { seeOther } from '../../../lib/flash';

const Read = defineSchema('notifications_read', { id: f.string({ max: 100 }).optional(), all: f.boolean() });

/** Marks one notification (`id`) or all (`all=1`) read for the signed-in user only. */
export async function POST(request: Request) {
  try {
    const ctx = await requireContext();
    const form = await request.formData();
    if (!verifyCsrf(request, form.get(CSRF_FIELD))) throw new HttpError(403, 'Invalid CSRF token');
    const read = Read.parseForm(form);
    if (read.ok && read.value.all) await notifications.markAllRead(ctx);
    else if (!read.ok || !read.value.id || !(await notifications.markRead(ctx, read.value.id))) throw new HttpError(404, 'Notification not found');
    return seeOther('/');
  } catch (e) {
    return httpErrorResponse(e);
  }
}
