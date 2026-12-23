import { CSRF_FIELD, HttpError, httpErrorResponse, verifyCsrf } from 'pledgestack/kit';
import { notifications, requireContext } from '../../../lib/app';
import { seeOther } from '../../../lib/flash';

/** Marks one notification (`id`) or all (`all=1`) read for the signed-in user only. */
export async function POST(request: Request) {
  try {
    const ctx = await requireContext();
    const form = await request.formData();
    if (!verifyCsrf(request, form.get(CSRF_FIELD))) throw new HttpError(403, 'Invalid CSRF token');
    if (form.get('all') === '1') await notifications.markAllRead(ctx);
    else {
      const id = form.get('id');
      if (typeof id !== 'string' || !(await notifications.markRead(ctx, id))) throw new HttpError(404, 'Notification not found');
    }
    return seeOther('/');
  } catch (e) {
    return httpErrorResponse(e);
  }
}
