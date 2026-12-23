import { defineSearchParams, pageParams } from 'pledgestack/kit';
import { Form } from 'pledgestack/kit/react';
import { FlashMessage } from '../FlashMessage';
import { Pager } from '../Pager';
import { csrfToken, repos, requireContext } from '../lib/app';
import { takeFlash } from '../lib/flash';
import { formatDay, ORG_NAMES, STATUS } from '../lib/format';
import { permissions } from '../lib/permissions';
import { Project } from '../lib/schema';

// Server-rendered with no client JS: the page reads the database and
// secrets through ../lib/app (server-only). Interactive parts go in sprouts (*.sprout.tsx).
export const hydration = 'none';

export const metadata = { title: 'Projects — Client portal' };

const listParams = defineSearchParams(pageParams({ pageSize: 50 }));

export default async function ProjectsPage({ searchParams }: { searchParams?: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'projects.read');
  const list = listParams.parse(searchParams ?? {});
  const { rows, total } = await (await repos()).projects.list(ctx.tenant, { ...list, sort: 'name' });
  const flash = await takeFlash();
  const canManage = permissions.can(ctx.user, 'projects.manage');
  return (
    <>
      <h1 data-section="projects">Projects of {ORG_NAMES[ctx.user.tenantId] ?? ctx.user.tenantId}</h1>
      <FlashMessage flash={flash} />
      {total === 0 ? <p>There are no projects yet. {canManage ? 'Create the first one below.' : 'They appear here once your agency creates them.'}</p> : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Projects table">
          <table>
            <thead><tr><th scope="col">Project</th><th scope="col">Status</th><th scope="col">Due</th></tr></thead>
            <tbody>
              {rows.map((p) => {
                const status = STATUS[p.status ?? 'active'];
                return (
                  <tr key={p.id}>
                    <td><a href={`/projects/${p.id}`}>{p.name}</a></td>
                    <td><span className={`badge ${status.color}`}>{status.label}</span></td>
                    <td>{formatDay(p.due_on)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager {...list} total={total} href={(page) => listParams.href('/projects', { ...list, page })} />
      {canManage && (
        <section className="panel" aria-labelledby="new-project">
          <h2 id="new-project">New project</h2>
          <Form action="/api/projects" schema={Project} fields={Project.formFields().filter((f) => f.name !== 'status')} csrfToken={await csrfToken()} errors={flash.errors} values={flash.values} submitLabel="Create project" />
        </section>
      )}
    </>
  );
}
