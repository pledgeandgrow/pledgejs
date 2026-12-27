/**
 * Renders a `pledge-report/v1` document as Markdown (a pull request, a wiki)
 * and as a self-contained HTML page (the document a reviewer opens, prints
 * and signs).
 *
 * Each section's data is described once as tables and key/value lists
 * (`sectionBlocks`), and both renderers draw from that description, so the
 * two outputs show the same facts.
 *
 * The HTML page loads nothing and runs no script. Its Content-Security-Policy
 * allows only its own stylesheet, pinned by hash. Every value is escaped: app
 * code (route names, comments, snippets) ends up on the page.
 */
import { createHash } from 'node:crypto';
import type { AccessEntry, AccessInventory } from './access-inventory';
import type { AuditFinding } from './audit';
import type { CapabilityChange } from './capability-diff';
import { SECTION_ORDER, type ComplianceReport, type ReportFinding, type ReportSection, type SectionId, type SectionStatus } from './compliance-report';
import type { PiiFlow } from './pii-flow';
import type { ManifestField, ManifestHost } from './privacy-manifest';
import type { QualifyRule } from './qualify';

/** A table cell: text, or code (monospace). */
export type Cell = string | { code: string };

export type Block =
  | { kind: 'table'; caption: string; columns: string[]; rows: Cell[][]; collapsed?: boolean }
  | { kind: 'pairs'; caption: string; rows: Array<[string, Cell]> };

const code = (s: string): Cell => ({ code: s });
const yesNo = (b: boolean | undefined) => (b ? 'yes' : 'no');
const at = (file?: string, line?: number) => (file ? code(line ? `${file}:${line}` : file) : '');

/** SHA-256 of the report JSON exactly as written to report.json. */
export function reportDigest(json: string): string {
  return `sha256:${createHash('sha256').update(json).digest('hex')}`;
}

// ── What each section shows ─────────────────────────────────────────────

function accessBlocks(inv: AccessInventory): Block[] {
  const guard = (e: AccessEntry) => (e.publicReason && !e.authenticated ? 'public (on purpose)' : e.signature && !e.authenticated ? 'signature' : yesNo(e.authenticated));
  const blocks: Block[] = [
    {
      kind: 'table',
      caption: 'Entries',
      columns: ['Entry', 'Kind', 'Permission', 'Signed in', 'Tenant', 'Middleware', 'Audited'],
      rows: inv.entries.map((e) => [code(e.name), e.kind, e.permissions.length ? e.permissions.join(', ') : '—', guard(e), yesNo(e.tenantScoped), yesNo(e.middleware), e.kind === 'action' ? yesNo(e.audited) : 'n/a']),
    },
  ];
  if (inv.roles.length) {
    blocks.push({
      kind: 'table',
      caption: 'Roles',
      columns: ['Role', 'Can'],
      rows: inv.roles.map((r) => [r.role, r.grants.includes('*') ? 'everything (*)' : r.effective.join(', ') || 'nothing']),
    });
  }
  blocks.push({
    kind: 'table',
    caption: 'Evidence',
    collapsed: true,
    columns: ['Entry', 'Where', 'What was found'],
    rows: inv.entries.map((e) => [code(e.name), at(e.file, e.line), [...(e.publicReason ? [`PUBLIC: ${e.publicReason}`] : []), ...e.evidence].join('; ') || 'no access check found']),
  });
  blocks.push({ kind: 'pairs', caption: 'Settings', rows: [['CSRF', inv.settings.csrf], ['Rate limiting', inv.settings.rateLimit], ['Middleware', inv.settings.middleware ? code(inv.settings.middleware) : 'none']] });
  return blocks;
}

function personalDataBlocks(data: { fields?: ManifestField[]; settings?: Record<string, unknown> }): Block[] {
  const blocks: Block[] = [];
  if (data.fields?.length) {
    blocks.push({
      kind: 'table',
      caption: 'Personal fields',
      columns: ['Field', 'Kind', 'Encrypted', 'Kept for', 'Purposes', 'Declared in'],
      rows: data.fields.map((f) => [code(f.field), f.kind, yesNo(f.encrypted), f.retain ?? 'until deleted', f.purposes?.join(', ') ?? 'any', at(f.file)]),
    });
  }
  if (data.settings) blocks.push({ kind: 'pairs', caption: 'Privacy settings', rows: Object.entries(data.settings).map(([k, v]) => [k, String(v)]) });
  return blocks;
}

function dataFlowBlocks(data: { flows?: PiiFlow[] }): Block[] {
  if (!data.flows?.length) return [];
  return [{
    kind: 'table',
    caption: 'Where personal data can go',
    columns: ['Field', 'Sink', 'Through', 'Where', 'Protection'],
    rows: data.flows.map((f) => [code(f.field), f.sink, code(f.via), at(f.file, f.line), f.protection]),
  }];
}

function networkBlocks(data: { enforced?: boolean; unrestricted?: boolean; hosts?: ManifestHost[] }): Block[] {
  const blocks: Block[] = [{ kind: 'pairs', caption: 'Egress', rows: [['Allowlist enforced at run time', yesNo(data.enforced)], ['Some code may contact any host', yesNo(data.unrestricted)]] }];
  if (data.hosts?.length) blocks.push({ kind: 'table', caption: 'Outbound hosts', columns: ['Host', 'Granted by'], rows: data.hosts.map((h) => [code(h.host), h.grantedBy.join(', ')]) });
  return blocks;
}

function dependencyBlocks(data: { packages?: Record<string, string[]>; gained?: CapabilityChange[]; reduced?: CapabilityChange[] }): Block[] {
  const blocks: Block[] = [];
  const change = (c: CapabilityChange): Cell[] => [code(c.name), c.kind, c.isNew ? 'new' : 'changed', c.added.join(', ') || '—', c.removed.join(', ') || '—'];
  if (data.gained?.length) blocks.push({ kind: 'table', caption: 'Gained capabilities since the lock', columns: ['Name', 'Kind', 'Change', 'Added', 'Removed'], rows: data.gained.map(change) });
  if (data.reduced?.length) blocks.push({ kind: 'table', caption: 'Reduced since the lock', columns: ['Name', 'Kind', 'Change', 'Added', 'Removed'], rows: data.reduced.map(change) });
  const withCaps = Object.entries(data.packages ?? {}).filter(([, caps]) => caps.length);
  if (withCaps.length) blocks.push({ kind: 'table', caption: 'What each package and module can do', collapsed: true, columns: ['Name', 'Capabilities'], rows: withCaps.map(([n, caps]) => [code(n), caps.join(', ')]) });
  return blocks;
}

function rulesBlocks(data: { rules?: QualifyRule[]; framework?: string }): Block[] {
  if (!data.rules) return data.framework ? [{ kind: 'pairs', caption: 'Framework', rows: [['pledgestack', data.framework]] }] : [];
  return [{ kind: 'table', caption: 'Exploit classes', columns: ['ID', 'Class', 'Coverage', 'Status', 'Test'], rows: data.rules.map((r) => [code(r.id), r.title, r.coverage, r.status, r.test ? code(r.test) : '—']) }];
}

function exceptionBlocks(data: { findings?: AuditFinding[] }): Block[] {
  if (!data.findings?.length) return [];
  return [{
    kind: 'table',
    caption: 'Escape hatches',
    columns: ['Where', 'What', 'Code', 'Justification'],
    rows: data.findings.map((f) => [at(f.file, f.line), f.description, code(f.snippet), f.justification ?? 'none']),
  }];
}

function pairsOf(caption: string, data: unknown): Block[] {
  if (!data || typeof data !== 'object') return [];
  const rows = Object.entries(data as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]): [string, Cell] => [k, Array.isArray(v) ? (v.length ? v.join('; ') : 'none') : v === null ? 'not set' : String(v)]);
  return rows.length ? [{ kind: 'pairs', caption, rows }] : [];
}

export function sectionBlocks(id: SectionId, section: ReportSection): Block[] {
  const d = section.data as never;
  switch (id) {
    case 'access': return accessBlocks(d);
    case 'personalData': return personalDataBlocks(d);
    case 'dataFlows': return dataFlowBlocks(d);
    case 'network': return networkBlocks(d);
    case 'dependencies': return dependencyBlocks(d);
    case 'rules': return rulesBlocks(d);
    case 'exceptions': return exceptionBlocks(d);
    case 'runtime': return pairsOf('Protections', d);
    case 'build': return pairsOf('Last build', d);
  }
}

const STATUS_LABEL: Record<SectionStatus, string> = { pass: 'pass', warn: 'warning', fail: 'fail', skipped: 'skipped' };
const LEVEL_LABEL = { error: 'error', warning: 'warning', info: 'info' } as const;

const findingsOf = (r: ComplianceReport, levels: ReadonlyArray<ReportFinding['level']>) =>
  SECTION_ORDER.flatMap((id) => r.sections[id].findings).filter((f) => levels.includes(f.level));

function commitText(r: ComplianceReport): string {
  return r.commit ? `${r.commit.sha.slice(0, 12)}${r.commit.dirty ? ' (with uncommitted changes)' : ''}` : 'not a git checkout';
}

// ── Markdown ────────────────────────────────────────────────────────────

function mdText(s: string): string {
  return s.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').replace(/([<>])/g, '\\$1');
}

function mdCell(c: Cell): string {
  if (typeof c === 'string') return mdText(c);
  const t = c.code.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
  const fence = t.includes('`') ? '``' : '`';
  return `${fence}${fence.length > 1 ? ' ' : ''}${t}${fence.length > 1 ? ' ' : ''}${fence}`;
}

function mdBlock(b: Block): string[] {
  const out: string[] = [];
  if (b.kind === 'table') {
    const table = [`| ${b.columns.join(' | ')} |`, `|${b.columns.map(() => '---').join('|')}|`, ...b.rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`)];
    if (b.collapsed) out.push(`<details><summary>${mdText(b.caption)} (${b.rows.length})</summary>`, '', ...table, '', '</details>');
    else out.push(`**${mdText(b.caption)}**`, '', ...table);
  } else {
    out.push(`**${mdText(b.caption)}**`, '', ...b.rows.map(([k, v]) => `- ${mdText(k)}: ${mdCell(v)}`));
  }
  out.push('');
  return out;
}

const MD_MARK: Record<SectionStatus, string> = { pass: '✓', warn: '⚠', fail: '✖', skipped: '–' };

export function renderReportMarkdown(r: ComplianceReport, digest?: string): string {
  const out: string[] = [
    `# Compliance report: ${mdText(r.app)}${r.version ? ` ${mdText(r.version)}` : ''}`,
    '',
    `Commit ${mdCell(code(commitText(r)))} · pledgestack ${mdText(r.framework.version)} · generated ${mdText(r.generatedAt)}${digest ? ` · report ${mdCell(code(digest))}` : ''}`,
    '',
    `**${r.counts.errors} error${r.counts.errors === 1 ? '' : 's'}, ${r.counts.warnings} warning${r.counts.warnings === 1 ? '' : 's'}.**`,
    '',
    '| Section | Status | Summary | Verdict |',
    '|---|---|---|---|',
    ...SECTION_ORDER.map((id) => {
      const s = r.sections[id];
      return `| [${mdText(s.title)}](#${anchor(id)}) | ${MD_MARK[s.status]} ${STATUS_LABEL[s.status]} | ${mdText(s.summary)} | ${mdText(s.verdict)} |`;
    }),
    '',
  ];
  const top = findingsOf(r, ['error', 'warning']);
  if (top.length) {
    out.push('## Findings', '', '| Level | Section | Code | Finding | Where |', '|---|---|---|---|---|');
    for (const f of top) out.push(`| ${LEVEL_LABEL[f.level]} | ${mdText(r.sections[f.section].title)} | ${mdCell(code(f.code))} | ${mdText(f.message)} | ${f.file ? mdCell(at(f.file, f.line)) : ''} |`);
    out.push('');
  }
  for (const id of SECTION_ORDER) {
    const s = r.sections[id];
    out.push(`<a id="${anchor(id)}"></a>`, '', `## ${mdText(s.title)}`, '', `${MD_MARK[s.status]} **${STATUS_LABEL[s.status]}**: ${mdText(s.verdict)}. ${mdText(s.summary)}.`, '');
    const info = s.findings.filter((f) => f.level === 'info');
    if (info.length) out.push(...info.map((f) => `- ${mdText(f.message)}${f.file ? ` (${mdCell(at(f.file, f.line))})` : ''}`), '');
    for (const b of sectionBlocks(id, s)) out.push(...mdBlock(b));
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

const anchor = (id: SectionId) => `section-${id.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

// ── HTML ────────────────────────────────────────────────────────────────

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c]);
}

/** Escaped text, with `backticked` spans as code (verdicts and messages use them). */
function prose(s: string): string {
  return escapeHtml(s).replace(/`([^`]+)`/g, '<code>$1</code>');
}

function htmlCell(c: Cell): string {
  return typeof c === 'string' ? prose(c) : `<code>${escapeHtml(c.code)}</code>`;
}

function htmlBlock(b: Block): string {
  if (b.kind === 'pairs') {
    return `<h4>${escapeHtml(b.caption)}</h4><dl class="pairs">${b.rows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${htmlCell(v)}</dd>`).join('')}</dl>`;
  }
  const table = `<div class="scroll"><table><thead><tr>${b.columns.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${b.rows
    .map((r) => `<tr>${r.map((c) => `<td>${htmlCell(c)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`;
  return b.collapsed
    ? `<details><summary>${escapeHtml(b.caption)} <span class="muted">(${b.rows.length})</span></summary>${table}</details>`
    : `<h4>${escapeHtml(b.caption)}</h4>${table}`;
}

function badge(status: SectionStatus): string {
  return `<span class="badge ${status}">${STATUS_LABEL[status]}</span>`;
}

function levelBadge(level: ReportFinding['level']): string {
  const cls = level === 'error' ? 'fail' : level === 'warning' ? 'warn' : 'skipped';
  return `<span class="badge ${cls}">${LEVEL_LABEL[level]}</span>`;
}

const STYLE = `
:root{color-scheme:light dark;--fg:#1d1f23;--muted:#5d6470;--bg:#fff;--panel:#f6f7f9;--line:#dfe2e7;--pass:#1a7f37;--warn:#9a6700;--fail:#c62828;--skip:#6b7280;--pass-bg:#e7f5ec;--warn-bg:#fff4d6;--fail-bg:#fde8e8;--skip-bg:#eef0f3}
@media (prefers-color-scheme:dark){:root{--fg:#e6e8eb;--muted:#a3a9b3;--bg:#15171a;--panel:#1d2024;--line:#33373d;--pass:#56d364;--warn:#e3b341;--fail:#ff7b72;--skip:#9aa1ab;--pass-bg:#16301f;--warn-bg:#352a0e;--fail-bg:#3d1716;--skip-bg:#25282d}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1080px;margin:0 auto;padding:40px 28px 64px}
h1{font-size:26px;line-height:1.25;margin:0 0 6px}
h2{font-size:19px;margin:44px 0 6px;padding-top:12px;border-top:1px solid var(--line)}
h3{font-size:16px;margin:28px 0 10px}
h4{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:22px 0 8px}
p{margin:6px 0}
.muted{color:var(--muted)}
.meta{color:var(--muted);font-size:14px;margin:0}
.meta code{font-size:13px}
.totals{display:flex;gap:12px;flex-wrap:wrap;margin:22px 0 8px}
.total{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:10px 16px;min-width:120px}
.total b{display:block;font-size:22px;font-variant-numeric:tabular-nums}
.total.errors b{color:var(--fail)}.total.warnings b{color:var(--warn)}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:left;vertical-align:top;padding:7px 10px;border-bottom:1px solid var(--line)}
th{font-weight:600;color:var(--muted);font-size:12.5px;white-space:nowrap}
code{font:12.5px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--panel);padding:1px 5px;border-radius:4px;overflow-wrap:anywhere}
.overview td:first-child a{color:inherit;font-weight:600;text-decoration:none}
.overview td:first-child a:hover{text-decoration:underline}
.badge{display:inline-block;font-size:12px;font-weight:600;line-height:1;padding:4px 8px;border-radius:999px;white-space:nowrap}
.badge.pass{color:var(--pass);background:var(--pass-bg)}.badge.warn{color:var(--warn);background:var(--warn-bg)}
.badge.fail{color:var(--fail);background:var(--fail-bg)}.badge.skipped{color:var(--skip);background:var(--skip-bg)}
.verdict{margin:4px 0 0}
ul.info{margin:8px 0;padding-left:20px;color:var(--muted)}
dl.pairs{display:grid;grid-template-columns:max-content 1fr;gap:6px 18px;margin:0;font-size:14px}
dl.pairs dt{color:var(--muted)}dl.pairs dd{margin:0}
details{margin:18px 0 0}
summary{cursor:pointer;font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);font-weight:600}
.signoff{margin-top:48px;border:1px solid var(--line);border-radius:10px;padding:20px 24px;background:var(--panel)}
.signoff h2{border:0;margin:0 0 6px;padding:0}
.lines{display:grid;grid-template-columns:repeat(3,1fr);gap:28px;margin-top:30px}
.lines div{border-top:1px solid var(--fg);padding-top:6px;font-size:13px;color:var(--muted)}
footer{margin-top:32px;font-size:13px;color:var(--muted)}
@media print{body{font-size:11pt;background:#fff;color:#000}main{max-width:none;padding:0}h2{break-after:avoid}tr,dl.pairs,.signoff{break-inside:avoid}details>*{display:block}details summary{display:none}.scroll{overflow:visible}}
`.trim();

export function renderReportHtml(r: ComplianceReport, digest: string): string {
  const styleHash = createHash('sha256').update(STYLE).digest('base64');
  const csp = `default-src 'none'; style-src 'sha256-${styleHash}'; img-src 'none'; form-action 'none'; base-uri 'none'`;
  const title = `Compliance report: ${r.app}${r.version ? ` ${r.version}` : ''}`;
  const top = findingsOf(r, ['error', 'warning']);

  const overview = `<div class="scroll"><table class="overview"><thead><tr><th scope="col">Section</th><th scope="col">Status</th><th scope="col">Summary</th><th scope="col">Verdict</th></tr></thead><tbody>${SECTION_ORDER.map((id) => {
    const s = r.sections[id];
    return `<tr><td><a href="#${anchor(id)}">${escapeHtml(s.title)}</a></td><td>${badge(s.status)}</td><td>${prose(s.summary)}</td><td>${prose(s.verdict)}</td></tr>`;
  }).join('')}</tbody></table></div>`;

  const findings = top.length
    ? `<h2 id="findings">Findings</h2><p class="muted">Errors fail <code>pledge report</code>; warnings fail it with <code>--strict</code>.</p><div class="scroll"><table><thead><tr><th scope="col">Level</th><th scope="col">Section</th><th scope="col">Finding</th><th scope="col">Where</th></tr></thead><tbody>${top
        .map((f) => `<tr><td>${levelBadge(f.level)}</td><td><a href="#${anchor(f.section)}">${escapeHtml(r.sections[f.section].title)}</a></td><td><code>${escapeHtml(f.code)}</code><br>${prose(f.message)}</td><td>${f.file ? htmlCell(at(f.file, f.line)) : ''}</td></tr>`)
        .join('')}</tbody></table></div>`
    : '<h2 id="findings">Findings</h2><p>No errors or warnings.</p>';

  const sections = SECTION_ORDER.map((id) => {
    const s = r.sections[id];
    const info = s.findings.filter((f) => f.level === 'info');
    return `<section id="${anchor(id)}"><h2>${escapeHtml(s.title)} ${badge(s.status)}</h2><p class="verdict"><b>${prose(s.verdict)}.</b> <span class="muted">${prose(s.summary)}.</span></p>${
      info.length ? `<ul class="info">${info.map((f) => `<li>${prose(f.message)}${f.file ? ` ${htmlCell(at(f.file, f.line))}` : ''}</li>`).join('')}</ul>` : ''
    }${sectionBlocks(id, s).map(htmlBlock).join('')}</section>`;
  }).join('');

  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="generator" content="pledgestack ${escapeHtml(r.framework.version)} (${escapeHtml(r.schema)})">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
<p class="meta">Commit <code>${escapeHtml(commitText(r))}</code> · pledgestack ${escapeHtml(r.framework.version)} · generated ${escapeHtml(r.generatedAt)}</p>
<div class="totals"><div class="total errors"><b>${r.counts.errors}</b>${plural(r.counts.errors, 'error').replace(/^\d+ /, '')}</div><div class="total warnings"><b>${r.counts.warnings}</b>${plural(r.counts.warnings, 'warning').replace(/^\d+ /, '')}</div><div class="total"><b>${r.counts.info}</b>notes</div></div>
${overview}
${findings}
${sections}
<section class="signoff" id="sign-off"><h2>Sign-off</h2>
<p>This report was generated from the code at the commit above. Signing it approves this exact report:</p>
<p><code>${escapeHtml(digest)}</code></p>
<p class="muted">The digest is the SHA-256 of <code>report.json</code> as written. If the file's digest differs, the report changed after it was signed.</p>
<div class="lines"><div>Reviewer</div><div>Date</div><div>Signature</div></div>
</section>
<footer>Generated by <code>pledge report</code>. Static analysis of the source and the last build: evidence of what the code does, not a certification.</footer>
</main>
</body>
</html>
`;
}
