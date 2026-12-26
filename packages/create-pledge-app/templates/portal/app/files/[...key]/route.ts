import { downloadHandler, sql, tenantScope, type TenantScope } from 'pledgestack/kit';
import { currentUser, downloadSecret, getDb, storage } from '../../lib/app';

/**
 * Serves only URLs signed by signDownloadUrl (expiring HMAC), and only to the
 * organisation they were made for; sandboxed, nosniff, no-store.
 */
export async function GET(request: Request) {
  const user = await currentUser();
  const tenant = user && tenantScope(user.tenantId);
  const response = await downloadHandler(storage, { secret: downloadSecret(), tenant: () => tenant })(request);
  // Only for a file whose signature was right: a guess learns no names.
  if (tenant && response.ok) {
    const name = await originalName(tenant, new URL(request.url).pathname.slice('/files/'.length));
    if (name) response.headers.set('content-disposition', `${response.headers.get('content-disposition') ?? 'attachment'}; ${filenameParameters(name)}`);
  }
  return response;
}

async function originalName(tenant: TenantScope, key: string): Promise<string | undefined> {
  const [file] = await (await getDb()).query<{ name: string }>(sql`SELECT name FROM project_files WHERE tenant_id = ${tenant.tenantId} AND storage_key = ${key}`);
  return file?.name;
}

/**
 * The name someone else typed, for a header (RFC 6266): plain letters for old
 * browsers, every character percent-encoded for the rest. Quotes, line breaks
 * and folders cannot get out of it.
 */
function filenameParameters(name: string): string {
  const safe = name.replace(/[\p{Cc}\p{Cf}\p{Cs}/\\]/gu, '_');
  const encoded = encodeURIComponent(safe).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `filename="${safe.replace(/[^\x20-\x7e]|["%]/g, '_')}"; filename*=UTF-8''${encoded}`;
}
