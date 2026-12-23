import { definePermissions } from 'pledgestack/kit';

/**
 * Client users only ever see their own organisation (tenant scope); within
 * it, roles decide what they can do. Agency staff manage projects.
 */
export const permissions = definePermissions({
  permissions: ['projects.read', 'projects.manage', 'files.read', 'files.upload', 'files.delete', 'team.read', 'team.invite'],
  roles: {
    member: ['projects.read', 'files.read', 'files.upload', 'team.read'],
    client_admin: ['projects.read', 'files.*', 'team.*'],
    staff: ['*'],
  },
});
