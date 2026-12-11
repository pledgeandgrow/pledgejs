import { defineSchema, f, type InferRow } from '@pledgestack/kit';

/** Each client organisation is a tenant: every query is scoped to it. */
export const Project = defineSchema('projects', {
  id: f.id(),
  name: f.string({ min: 2, max: 120 }).label('Project name'),
  status: f.enum(['active', 'review', 'done'] as const).default('active'),
  due_on: f.date().optional().label('Due on'),
}, { tenantColumn: 'tenant_id' });

export const ProjectFile = defineSchema('project_files', {
  id: f.id(),
  project_id: f.string({ max: 64 }),
  name: f.string({ max: 200 }),
  storage_key: f.string({ max: 300 }),
  size: f.int({ min: 0 }),
}, { tenantColumn: 'tenant_id' });

export const Invite = defineSchema('invites', {
  id: f.id(),
  email: f.email().pii().label('Email'),
  role: f.enum(['member', 'client_admin'] as const).default('member').label('Role'),
}, { tenantColumn: 'tenant_id' });

export type ProjectRow = InferRow<typeof Project>;
