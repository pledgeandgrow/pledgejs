import { action, HttpError, tenantStorage } from 'pledgestack/kit';
import { auditLog, repos, storage } from './app';
import { permissions } from './permissions';
import { FileRef, Project, ProjectUpdate } from './schema';

export const createProject = action(
  { name: 'projects.create', input: Project, permission: 'projects.manage', permissions, audit: { log: auditLog } },
  async (input, ctx) => (await repos()).projects.create(ctx.tenant!, { name: input.name, due_on: input.due_on, status: 'active' }),
);

export const updateProject = action(
  {
    name: 'projects.update', input: ProjectUpdate, permission: 'projects.manage', permissions,
    audit: { log: auditLog, target: (input) => `projects/${input.id}`, before: async (input, ctx) => (await repos()).projects.get(ctx.tenant!, input.id) },
  },
  async (input, ctx) => {
    const row = await (await repos()).projects.update(ctx.tenant!, input.id, { status: input.status, due_on: input.due_on });
    if (!row) throw new HttpError(404, 'Project not found');
    return row;
  },
);

export const deleteFile = action(
  { name: 'files.delete', input: FileRef, permission: 'files.delete', permissions, audit: { log: auditLog, target: (input) => `project_files/${input.id}` } },
  async (input, ctx) => {
    const { files } = await repos();
    const file = await files.get(ctx.tenant!, input.id);
    if (!file) throw new HttpError(404, 'File not found');
    await tenantStorage(storage, ctx.tenant!).delete(file.storage_key);
    await files.remove(ctx.tenant!, file.id);
    return { project_id: file.project_id };
  },
);
