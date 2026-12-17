/**
 * Whether error details (messages, paths) may reach the client: only when the
 * server runs in dev mode AND NODE_ENV does not say production. Either one
 * saying production hides them. Gating on NODE_ENV alone leaked details on
 * the edge adapters (Lambda, Netlify, Vercel, Cloudflare, Deno), which run
 * with isDev false and often no NODE_ENV.
 */
export function showErrorDetails(isDev: boolean): boolean {
  return isDev && process.env.NODE_ENV !== 'production';
}
