/**
 * The pages of an app that its build does not list. By name: a count would
 * let an API route, or a page listed twice, stand in for a missing page.
 *
 * @param {string[]} files files under `app/`, relative to it
 * @param {{ file?: string }[]} routes `routes` of `.pledge/__pledge_ps_manifest.json`
 */
export function missingPages(files, routes) {
  const slashes = (file) => file.replaceAll('\\', '/');
  const listed = new Set(routes.map((r) => slashes(r.file ?? '')));
  return files.map((f) => `app/${slashes(f)}`).filter((f) => /\/page\.tsx$/.test(f) && !listed.has(f));
}
