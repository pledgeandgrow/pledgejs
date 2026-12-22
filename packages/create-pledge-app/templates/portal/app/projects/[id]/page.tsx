import { HttpError, signDownloadUrl } from 'pledgestack/kit';
import { csrfToken, downloadSecret, repos, requireContext } from '../../lib/app';
import { permissions } from '../../lib/permissions';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in sprouts (*.sprout.tsx).
export const hydration = 'none';

export default async function ProjectPage({ params }: { params: { id: string } }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'projects.read');
  const { projects, files } = await repos();
  // Tenant-scoped lookup: another client's project id simply isn't found.
  const project = await projects.get(ctx.tenant, params.id);
  if (!project) throw new HttpError(404, 'Project not found');
  const { rows } = await files.list(ctx.tenant, { filters: { project_id: project.id }, pageSize: 200 });
  const canDownload = permissions.can(ctx.user, 'files.read');
  return (
    <div className="table-container">
      <h1>{project.name}</h1>
      <table className="table">
        <thead><tr><th scope="col">File</th><th scope="col">Size</th></tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={2}>No files yet.</td></tr>}
          {rows.map((f) => (
            <tr key={f.id}>
              <td>{canDownload ? <a href={signDownloadUrl(f.storage_key, { secret: downloadSecret(), expiresInSeconds: 300 })}>{f.name}</a> : f.name}</td>
              <td>{Math.ceil(f.size / 1024)} KiB</td>
            </tr>
          ))}
        </tbody>
      </table>
      {permissions.can(ctx.user, 'files.upload') && (
        <form method="post" action={`/api/projects/${project.id}/files`} encType="multipart/form-data" style={{ padding: '1.5rem' }}>
          <input type="hidden" name="_csrf" value={await csrfToken()} />
          <input type="file" name="file" accept="image/png,image/jpeg,image/webp,application/pdf" required />
          <button type="submit" className="badge blue">Upload</button>
        </form>
      )}
    </div>
  );
}
