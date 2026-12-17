/**
 * Exports for security tools:
 *
 *   - SARIF 2.1.0 (GitHub code scanning, most SAST dashboards): the
 *     compliance report's findings (`pledge report --sarif <file>`) and
 *     `pledge probe`'s (`--sarif <file>`).
 *   - OpenAPI 3.1 (Burp Suite, OWASP ZAP, Postman): every route and page
 *     the access inventory found, with what each requires
 *     (`pledge report access --openapi <file>`). A tester starts from the
 *     real attack surface, signed-in requirements and permissions included,
 *     instead of crawling for it.
 */
import { ACTION_ENDPOINT } from 'pledgestack-shared';
import type { AccessEntry, AccessInventory } from './access-inventory';
import type { ComplianceReport, ReportFinding } from './compliance-report';
import type { ProbeResult } from './probe';

const SARIF_SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';
const INFO_URI = 'https://github.com/pledgestack/pledgestack/blob/main/docs/security.md';

interface SarifResult {
  ruleId: string;
  level: 'error' | 'warning' | 'note';
  message: { text: string };
  locations?: Array<{ physicalLocation: { artifactLocation: { uri: string; uriBaseId: string }; region?: { startLine: number } } }>;
  partialFingerprints?: Record<string, string>;
}

function sarifLog(tool: string, version: string, rules: Map<string, string>, results: SarifResult[]) {
  return {
    $schema: SARIF_SCHEMA,
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: tool,
            version,
            informationUri: INFO_URI,
            rules: [...rules].map(([id, text]) => ({ id, shortDescription: { text } })),
          },
        },
        // File paths are relative to the project root; code scanning in a monorepo maps them with `srcRoot`.
        originalUriBaseIds: { PROJECTROOT: { description: { text: 'The PledgeStack project root (where pledge.config.ts is).' } } },
        results,
      },
    ],
  };
}

const location = (file: string | undefined, line: number | undefined, srcRoot: string) =>
  file
    ? [{ physicalLocation: { artifactLocation: { uri: `${srcRoot}${file}`.replace(/\\/g, '/'), uriBaseId: 'PROJECTROOT' }, ...(line ? { region: { startLine: line } } : {}) } }]
    : undefined;

/**
 * The report's findings as SARIF. `srcRoot` prefixes file paths (e.g.
 * `apps/shop/` when the app is not at the repository root).
 */
export function reportSarif(report: ComplianceReport, srcRoot = ''): object {
  const rules = new Map<string, string>();
  const results: SarifResult[] = [];
  for (const section of Object.values(report.sections)) {
    for (const f of section.findings as ReportFinding[]) {
      rules.set(f.code, `${section.title}: ${f.code.toLowerCase().replace(/_/g, ' ')}`);
      results.push({
        ruleId: f.code,
        level: f.level === 'info' ? 'note' : f.level === 'warning' ? 'warning' : 'error',
        message: { text: f.message },
        locations: location(f.file, f.line, srcRoot),
        partialFingerprints: { pledgeFinding: `${f.section}/${f.code}/${f.file ?? ''}/${f.message}` },
      });
    }
  }
  return sarifLog('pledge report', report.framework?.version ?? 'unknown', rules, results);
}

const PROBE_RULES: Record<string, string> = {
  auth: 'Entry that requires sign-in answers signed out',
  csrf: 'Cross-site write accepted',
  redirect: 'Open redirect',
  traversal: 'Path traversal or exposed file',
  'header-injection': 'Header injection',
  reflection: 'Reflected markup (XSS)',
  ssrf: 'Server-side request forgery',
  errors: 'Error details exposed',
  headers: 'Missing security header or cookie flag',
  'no-js': 'Page does not work without JavaScript',
};

export function probeSarif(result: ProbeResult, srcRoot = ''): object {
  const rules = new Map<string, string>();
  const results = result.findings.map((f): SarifResult => {
    const id = `PROBE_${f.check.toUpperCase().replace(/-/g, '_')}`;
    rules.set(id, PROBE_RULES[f.check] ?? f.check);
    return {
      ruleId: id,
      level: f.level,
      message: { text: `${f.method} ${f.path}: ${f.message} (${result.target})` },
      locations: location(f.file, f.line, srcRoot),
      partialFingerprints: { pledgeFinding: `${f.check}/${f.method}/${f.path}/${f.message}` },
    };
  });
  return sarifLog('pledge probe', 'pledge-probe/v1', rules, results);
}

const ROUTE_RE = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS) (\/\S*)$/;

/** `/orders/[id]`, `/docs/[...slug]` and `/x/:id` as an OpenAPI path with its parameters. */
function openApiPath(pattern: string): { path: string; params: string[] } {
  const params: string[] = [];
  const path = pattern
    .replace(/\[\[?\.\.\.([^\]]+)\]\]?/g, (_, n: string) => (params.push(n), `{${n}}`))
    .replace(/\[([^\]]+)\]/g, (_, n: string) => (params.push(n), `{${n}}`))
    .replace(/:([A-Za-z_]\w*)\*?/g, (_, n: string) => (params.push(n), `{${n}}`));
  return { path: path || '/', params };
}

function operation(e: AccessEntry, method: string, params: string[]) {
  const open = !e.authenticated && !e.permissions.length && !e.signature;
  return {
    summary: e.publicReason ? `Public on purpose: ${e.publicReason}` : open ? 'No sign-in check found' : e.permissions.length ? `Requires ${e.permissions.join(', ')}` : e.signature ? 'Signed requests only' : 'Requires a signed-in user',
    operationId: `${method.toLowerCase()}${e.name.replace(/^\w+ /, '').replace(/[^A-Za-z0-9]+/g, '_')}`,
    tags: [e.kind],
    parameters: params.map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
    ...(open ? { security: [] } : e.signature && !e.authenticated ? { security: [{ signature: [] }] } : { security: [{ session: [] }] }),
    responses: method === 'GET' && e.kind === 'page' ? { '200': { description: 'HTML page', content: { 'text/html': {} } } } : { default: { description: 'Response' } },
    'x-pledge': {
      file: e.file,
      line: e.line,
      write: e.write,
      permissions: e.permissions,
      checkedPermissions: e.checkedPermissions,
      authenticated: e.authenticated,
      signature: e.signature,
      middleware: e.middleware,
      tenantScoped: e.tenantScoped,
      ...(e.publicReason ? { publicReason: e.publicReason } : {}),
      evidence: e.evidence,
    },
  };
}

/** The access inventory as an OpenAPI 3.1 document. */
export function accessOpenApi(inv: AccessInventory, serverUrl?: string): object {
  const paths: Record<string, Record<string, unknown>> = {};
  const actions: object[] = [];
  for (const e of inv.entries) {
    const m = ROUTE_RE.exec(e.name);
    if ((e.kind === 'route' && m) || e.kind === 'page') {
      const method = m ? m[1] : 'GET';
      const { path, params } = openApiPath(m ? m[2] : e.name);
      (paths[path] ??= {})[method.toLowerCase()] = operation(e, method, params);
    } else {
      actions.push({ name: e.name, kind: e.kind, write: e.write, permissions: e.permissions, authenticated: e.authenticated, file: e.file, line: e.line });
    }
  }
  if (actions.length) {
    paths[ACTION_ENDPOINT] = {
      post: {
        summary: 'Server actions and functions (form posts and RPC). Each action is listed in x-pledge-actions with its requirements.',
        operationId: 'pledgeAction',
        tags: ['action'],
        security: [{ session: [] }, {}],
        responses: { default: { description: 'Action result' } },
        'x-pledge-actions': actions,
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: `${inv.app}: attack surface`, version: inv.schema, description: 'Generated by `pledge report access --openapi` from the code: every route and page, and what each requires.' },
    ...(serverUrl ? { servers: [{ url: serverUrl }] } : {}),
    paths,
    components: {
      securitySchemes: {
        session: { type: 'apiKey', in: 'cookie', name: '__Host-pledge_session', description: 'Signed-in session (`__pledge_session` over plain HTTP).' },
        signature: { type: 'apiKey', in: 'header', name: 'x-signature', description: 'Signed requests (webhooks); the header name depends on the sender.' },
      },
    },
    'x-pledge': { settings: inv.settings, roles: inv.roles, permissions: inv.permissions },
  };
}
