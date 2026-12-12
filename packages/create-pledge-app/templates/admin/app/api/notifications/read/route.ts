import { CSRF_FIELD, HttpError, httpErrorResponse, verifyCsrf } from '@pledgestack/kit';
import { notifications, requireContext, seeOther } from '../../../lib/app';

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
    const back = request.headers.get('referer');
    return seeOther(request, back && new URL(back).origin === new URL(request.url).origin ? new URL(back).pathname : '/');
  } catch (e) {
    return httpErrorResponse(e);
  }
}
