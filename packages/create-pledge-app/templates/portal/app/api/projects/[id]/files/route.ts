import { CSRF_FIELD, HttpError, httpErrorResponse, UploadError, verifyCsrf } from '@pledgestack/kit';
import { auditLog, repos, requireContext, uploaderFor } from '../../../../lib/app';
import { permissions } from '../../../../lib/permissions';

/**
 * Multipart upload: CSRF, permission and tenant checks first, then the
 * uploader sniffs the real content type, enforces the size cap and picks a
 * random storage key (the client's filename is display-only).
 */
export async function POST(request: Request) {
  try {
    // Route handlers receive only the Request: take the id from the path.
    const projectId = /^\/api\/projects\/([A-Za-z0-9-]{1,64})\/files\/?$/.exec(new URL(request.url).pathname)?.[1];
    if (!projectId) throw new HttpError(404, 'Project not found');
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'files.upload');
    const declared = Number(request.headers.get('content-length') ?? '0');
    if (declared > 11 * 1024 * 1024) throw new HttpError(413, 'File too large');
    const form = await request.formData();
    if (!verifyCsrf(request, form.get(CSRF_FIELD))) throw new HttpError(403, 'Invalid CSRF token');
    const { projects, files } = await repos();
    const project = await projects.get(ctx.tenant, projectId);
    if (!project) throw new HttpError(404, 'Project not found');
    const file = form.get('file');
    if (!(file instanceof File)) throw new HttpError(422, 'Choose a file');
    const stored = await uploaderFor(ctx.user.tenantId).accept(file);
    const row = await files.create(ctx.tenant, { project_id: project.id, name: file.name.slice(0, 200) || 'file', storage_key: stored.key, size: stored.size });
    await auditLog.record({ actor: ctx.user.id, tenant: ctx.user.tenantId, action: 'files.upload', target: `project_files/${row.id}`, outcome: 'success' });
    return new Response(null, { status: 303, headers: { location: `/projects/${project.id}` } });
  } catch (e) {
    if (e instanceof UploadError) return Response.json({ error: e.message, code: e.code }, { status: 422 });
    return httpErrorResponse(e);
  }
}
