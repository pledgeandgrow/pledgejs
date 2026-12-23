import { defineSchema, f, type InferRow } from 'pledgestack/kit';

/** Each client organisation is a tenant: every query is scoped to it. The tables are made by migrations/*.sql. */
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
  /** ISO time. */
  uploaded_at: f.string({ max: 40 }),
  /** Id of the user who uploaded it. */
  uploaded_by: f.string({ max: 64 }),
}, { tenantColumn: 'tenant_id' });

/** What staff may change on a project. */
export const ProjectUpdate = defineSchema('project_update', {
  id: f.string({ max: 64 }),
  status: f.enum(['active', 'review', 'done'] as const),
  due_on: f.date().optional().label('Due on'),
});

export const FileRef = defineSchema('file_ref', { id: f.string({ max: 64 }) });

export const InviteRef = defineSchema('invite_ref', { id: f.string({ max: 64 }) });

/** What the invite form may set: the rest of an invite is decided on the server. */
export const InviteInput = defineSchema('invite_input', {
  email: f.email().pii().label('Email'),
  role: f.enum(['member', 'client_admin'] as const).default('member').label('Role'),
});

/**
 * A stored invite. Only the SHA-256 of the emailed token is kept, so a
 * database leak does not leak working invite links.
 */
export const Invite = defineSchema('invites', {
  id: f.id(),
  email: f.email().pii().label('Email'),
  role: f.enum(['member', 'client_admin'] as const).default('member').label('Role'),
  token_hash: f.string({ min: 64, max: 64 }),
  /** ISO time after which the link no longer works. */
  expires_at: f.string({ max: 40 }),
  /** ISO time the invite was accepted; a link works once. */
  accepted_at: f.string({ max: 40 }).optional(),
}, { tenantColumn: 'tenant_id' });

export type InviteRow = InferRow<typeof Invite>;

export type ProjectRow = InferRow<typeof Project>;
