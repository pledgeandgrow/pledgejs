import { CSRF_FIELD, HttpError, UploadError, verifyCsrf } from 'pledgestack/kit';
import { auditLog, repos, requireContext, uploaderFor } from '../../../../lib/app';
import { formError, seeOther, setFlash } from '../../../../lib/flash';
import { permissions } from '../../../../lib/permissions';

/** Why an upload was refused, for the person who chose the file. */
const REFUSED: Partial<Record<UploadError['code'], string>> = {
  too_large: 'This file is larger than 10 MB.',
  empty: 'This file is empty.',
  unsupported_type: 'Only PNG, JPEG, WebP and PDF files can be uploaded.',
  not_allowed: 'Only PNG, JPEG, WebP and PDF files can be uploaded.',
  type_mismatch: 'The content of this file does not match its name. Save it again in the right format.',
  active_content: 'This file contains scripts, which are not allowed.',
};

/**
 * Multipart upload: CSRF, permission and tenant checks first, then the
 * uploader sniffs the real content type, enforces the size cap and picks a
 * random storage key (the client's filename is display-only).
 */
export async function POST(request: Request) {
  // Route handlers receive only the Request: take the id from the path.
  const projectId = /^\/api\/projects\/([A-Za-z0-9-]{1,64})\/files\/?$/.exec(new URL(request.url).pathname)?.[1];
  const page = projectId ? `/projects/${projectId}` : '/projects';
  try {
    if (!projectId) throw new HttpError(404, 'Project not found');
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'files.upload');
    const declared = Number(request.headers.get('content-length') ?? '0');
    if (declared > 11 * 1024 * 1024) throw new HttpError(413, 'This file is larger than 10 MB');
    const form = await request.formData();
    if (!verifyCsrf(request, form.get(CSRF_FIELD))) throw new HttpError(403, 'Invalid CSRF token');
    const { projects, files } = await repos();
    const project = await projects.get(ctx.tenant, projectId);
    if (!project) throw new HttpError(404, 'Project not found');
    const file = form.get('file');
    // A form sent without choosing a file holds an empty one without a name.
    if (!(file instanceof File) || (file.size === 0 && !file.name)) throw new HttpError(422, 'Choose a file');
    const stored = await uploaderFor(ctx.user.tenantId).accept(file);
    const row = await files.create(ctx.tenant, { project_id: project.id, name: file.name.slice(0, 200) || 'file', storage_key: stored.key, size: stored.size, uploaded_at: new Date().toISOString(), uploaded_by: ctx.user.id });
    await auditLog.record({ actor: ctx.user.id, tenant: ctx.user.tenantId, action: 'files.upload', target: `project_files/${row.id}`, outcome: 'success' });
    setFlash({ ok: 'The file was uploaded.' });
    return seeOther(page);
  } catch (e) {
    return formError(e instanceof UploadError ? new HttpError(422, REFUSED[e.code] ?? e.message) : e, request, page);
  }
}
