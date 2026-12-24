// pledge:stub: `pledge add auth` replaces this file with one that reads the users table.

/** What to call these accounts on screen: id → name. The demo users have only an id, which is shown as it is. */
export async function accountNames(_tenantId: string, _ids: Iterable<string>): Promise<Map<string, string>> {
  return new Map();
}
