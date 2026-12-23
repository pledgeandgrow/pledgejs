/** @jsxImportSource pledgestack-html */
// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { renderToHtml } from 'pledgestack-html';
import {
  Breadcrumbs, Button, Card, CheckboxGroup, Dialog, DialogClose, DialogOpen, EmptyState, ErrorSummary, Facts, Input, Menu, PageHeader, Progress, RadioGroup, Stat, Table, Tabs, breadcrumbData,
} from './index';

const crumbs = [{ label: 'Home', href: '/' }, { label: 'Orders', href: '/orders' }];

describe('ui: dialogs, menus, choices, summaries', () => {
  it('a page made of all of them passes axe', async () => {
    document.documentElement.lang = 'en';
    document.title = 'Orders';
    document.body.innerHTML = await renderToHtml(
      <main>
        <Breadcrumbs items={crumbs} />
        <PageHeader title="Orders" actions={<Menu label="More" items={[{ label: 'Export', href: '/export' }, { label: 'Delete', form: 'del', danger: true }]} />} />
        <form id="del" method="post" />
        <ErrorSummary errors={{ email: 'Enter an email', plan: ['Pick a plan', 'x'], ok: undefined }} />
        <Tabs label="Views" items={[{ href: '?tab=a', label: 'All', current: true }, { href: '?tab=b', label: 'Late' }]} />
        <Input name="email" label="Email" error="Enter an email" />
        <RadioGroup name="plan" label="Plan" value="b" required error="Pick a plan" options={[{ value: 'a', label: 'A', hint: 'Small' }, { value: 'b', label: 'B' }]} />
        <CheckboxGroup name="tags" label="Tags" values={['x']} hint="Any" options={[{ value: 'x', label: 'X' }, { value: 'y', label: 'Y', disabled: true }]} />
        <Progress id="p" label="Upload" value={30} max={60} />
        <Progress id="q" label="Waiting" />
        <Card title="Facts" id="f"><Facts items={[{ name: 'Status', value: 'Paid' }]} /><Stat label="Revenue" value="€10" change="+2%" /></Card>
        <EmptyState title="No orders" action={<Button>Add one</Button>}>They appear here.</EmptyState>
        <Table caption="Orders" columns={[{ header: 'Id', cell: 'id', rowHeader: true, sort: { href: '?sort=id', direction: 'ascending' } }]} rows={[{ id: 1 }]} />
        <DialogOpen dialog="d">Delete…</DialogOpen>
        <Dialog id="d" title="Delete the order?" footer={<DialogClose dialog="d">Keep</DialogClose>}>It cannot be undone.</Dialog>
      </main>,
    );
    const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' ')}`)).toEqual([]);
  });

  it('a dialog opens as a modal where commands exist, and as a popover elsewhere', async () => {
    const open = await renderToHtml(<DialogOpen dialog="d">Open</DialogOpen>);
    for (const part of ['type="button"', 'command="show-modal"', 'commandfor="d"', 'popovertarget="d"', 'aria-haspopup="dialog"']) expect(open).toContain(part);
    const dialog = await renderToHtml(<Dialog id="d" title="T">x</Dialog>);
    expect(dialog).toContain('<dialog id="d" popover="auto" aria-labelledby="d-title" class="ps-dialog">');
    expect(dialog).toContain('command="close" commandfor="d"');
  });

  it('the error summary links each first message to its field, and is absent without errors', async () => {
    const out = await renderToHtml(<ErrorSummary errors={{ email: ['Enter an email', 'second'], 'a.b': 'Bad' }} />);
    expect(out).toContain('<li><a href="#field-email">Enter an email</a></li><li><a href="#field-a-b">Bad</a></li>');
    expect(await renderToHtml(<ErrorSummary errors={{ email: undefined, x: [] }} />)).toBe('');
  });

  it('radio buttons: one name, the chosen one checked, all required', async () => {
    const out = await renderToHtml(<RadioGroup name="plan" label="Plan" value="b" required options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} />);
    expect(out.match(/name="plan"/g)).toHaveLength(2);
    expect(out).toMatch(/value="b" checked required/);
    expect(out).not.toMatch(/value="a" checked/);
  });

  it('progress is clamped, and says nothing about an unknown end', async () => {
    expect(await renderToHtml(<Progress id="p" label="L" value={500} />)).toContain('100%');
    expect(await renderToHtml(<Progress id="p" label="L" />)).not.toContain('value=');
  });

  it('breadcrumbs mark the current page and give the same list to search engines', async () => {
    expect(await renderToHtml(<Breadcrumbs items={crumbs} />)).toContain('<li><a href="/">Home</a></li><li><span aria-current="page">Orders</span></li>');
    expect(breadcrumbData(crumbs, 'https://acme.test')).toMatchObject({ itemListElement: [{ position: 1, item: 'https://acme.test/' }, { position: 2, name: 'Orders', item: 'https://acme.test/orders' }] });
  });
});

describe('ui.css colours', () => {
  const css = readFileSync(resolve(fileURLToPath(import.meta.url), '../../ui.css'), 'utf8').replace(/\r\n/g, '\n');
  const theme = (block: string) => Object.fromEntries([...block.matchAll(/--ps-([\w-]+):\s*(#[\da-f]{6})/g)].map((m) => [m[1], m[2]]));
  const light = theme(css.slice(css.indexOf(':root {'), css.indexOf('}')));
  const darkAuto = theme(css.slice(css.indexOf(':root:not('), css.indexOf(':root[data-theme="dark"]')));
  const darkSet = theme(css.slice(css.indexOf(':root[data-theme="dark"]'), css.indexOf('body {')));
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };

  it('paper gets the content, not the controls, and no clipped tables', () => {
    const print = css.slice(css.indexOf('@media print'));
    expect(print).toMatch(/\.ps-nav,[^{]*\.ps-btn[^{]*\{ display: none/);
    expect(print).toContain('.ps-table-wrap { overflow: visible; }');
  });

  it('both ways to get the dark theme have the same colours', () => expect(darkSet).toEqual(darkAuto));

  it.each([['light', light], ['dark', darkAuto]])('%s: text reaches 4.5:1, the edges of controls 3:1 (WCAG 1.4.3, 1.4.11)', (_, c) => {
    const text = [['text', 'bg'], ['text', 'surface'], ['muted', 'bg'], ['muted', 'surface'], ['primary-text', 'primary'], ['danger-text', 'danger'], ['danger-fg', 'bg'],
      ...['info', 'success', 'warning', 'danger', 'neutral'].map((t) => [`${t}-fg`, `${t}-bg`])];
    for (const [fg, bg] of text) expect(contrast(c[fg], c[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    for (const edge of ['control-border', 'focus', 'primary']) expect(contrast(c[edge], c.bg), edge).toBeGreaterThanOrEqual(3);
  });
});
