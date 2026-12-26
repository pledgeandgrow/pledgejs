import type { PageInputProps } from 'pledgestack';
import { CSRF_FIELD, defineSchema, defineSearchParams, f, HttpError, pageParams, signDownloadUrl } from 'pledgestack/kit';
import { FlashMessage } from '../../FlashMessage';
import { Pager } from '../../Pager';
import { csrfToken, downloadSecret, repos, requireContext } from '../../lib/app';
import { takeFlash } from '../../lib/flash';
import { formatDay, formatSize, formatTime, STATUS } from '../../lib/format';
import { permissions } from '../../lib/permissions';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in sprouts (*.sprout.tsx).
export const hydration = 'none';

export const metadata = { title: 'Project — Client portal' };

/** Checked before the page runs: params the schema refuses are a 404, search params a 400. */
export const input = {
  params: defineSchema('project_params', { id: f.string({ pattern: /^[A-Za-z0-9-]{1,64}$/ }) }),
  searchParams: defineSearchParams(pageParams({ pageSize: 50 })),
};

export default async function ProjectPage({ params, searchParams: list }: PageInputProps<typeof input>) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'projects.read');
  const { projects, files } = await repos();
  // Tenant-scoped lookup: another client's project id simply isn't found.
  const project = await projects.get(ctx.tenant, params.id);
  if (!project) throw new HttpError(404, 'Project not found');
  const { rows, total } = await files.list(ctx.tenant, { ...list, filters: { project_id: project.id }, sort: 'uploaded_at', dir: 'desc' });
  const canDownload = permissions.can(ctx.user, 'files.read');
  const canDelete = permissions.can(ctx.user, 'files.delete');
  const status = STATUS[project.status ?? 'active'];
  const token = await csrfToken();
  return (
    <>
      <p><a href="/projects">All projects</a></p>
      <h1 data-section="projects">{project.name}</h1>
      <FlashMessage flash={await takeFlash()} />
      <p><span className={`badge ${status.color}`}>{status.label}</span> {project.due_on && <>Due on {formatDay(project.due_on)}</>}</p>
      {permissions.can(ctx.user, 'projects.manage') && (
        <form method="post" action={`/api/projects/${project.id}`} className="filters">
          <input type="hidden" name={CSRF_FIELD} value={token} />
          <input type="hidden" name="id" value={project.id} />
          <label>
            Status
            <select name="status" defaultValue={project.status}>
              {Object.entries(STATUS).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label>Due on <input type="date" name="due_on" defaultValue={project.due_on?.toISOString().slice(0, 10)} /></label>
          <button type="submit" className="button">Save</button>
        </form>
      )}
      <h2>Files</h2>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Files table">
        <table>
          <thead>
            <tr>
              <th scope="col">File</th><th scope="col">Size</th><th scope="col">Uploaded</th><th scope="col">By</th>
              {canDelete && <th scope="col">Remove</th>}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={canDelete ? 5 : 4}>No files yet.</td></tr>}
            {rows.map((f) => (
              <tr key={f.id}>
                <td>{canDownload ? <a href={signDownloadUrl(f.storage_key, { secret: downloadSecret(), expiresInSeconds: 300, tenant: ctx.tenant })}>{f.name}</a> : f.name}</td>
                <td>{formatSize(f.size)}</td>
                <td>{formatTime(f.uploaded_at)}</td>
                <td>{f.uploaded_by}</td>
                {canDelete && (
                  <td>
                    <form method="post" action="/api/files/delete">
                      <input type="hidden" name={CSRF_FIELD} value={token} />
                      <input type="hidden" name="id" value={f.id} />
                      <button type="submit" className="button danger" aria-label={`Delete ${f.name}`}>Delete</button>
                    </form>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager {...list} total={total} href={(page) => input.searchParams.href(`/projects/${project.id}`, { ...list, page })} />
      {permissions.can(ctx.user, 'files.upload') && (
        <section className="panel" aria-labelledby="upload">
          <h2 id="upload">Upload a file</h2>
          <form method="post" action={`/api/projects/${project.id}/files`} encType="multipart/form-data">
            <input type="hidden" name={CSRF_FIELD} value={token} />
            <div className="field">
              <label htmlFor="file">File</label>
              <input id="file" type="file" name="file" accept="image/png,image/jpeg,image/webp,application/pdf" aria-describedby="file-rules" required />
              <span id="file-rules" className="muted">PNG, JPEG, WebP or PDF, up to 10 MB.</span>
            </div>
            <button type="submit">Upload</button>
          </form>
        </section>
      )}
    </>
  );
}
