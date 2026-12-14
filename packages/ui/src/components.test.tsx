/** @jsxImportSource pledgestack-html */
import { describe, expect, it } from 'vitest';
import { renderToHtml } from 'pledgestack-html';
import { Alert, Badge, Button, Card, Checkbox, Input, LinkButton, Nav, PageHeader, Pagination, Select, Stack, Table, paginationWindow } from './components';

describe('@pledgestack/ui', () => {
  it('Button defaults to type="button" and maps variants to classes', async () => {
    expect(await renderToHtml(<Button>Save</Button>)).toBe('<button type="button" class="ps-btn ps-btn--primary">Save</button>');
    expect(await renderToHtml(<Button variant="danger" size="sm" type="submit" disabled>Delete</Button>)).toBe(
      '<button disabled type="submit" class="ps-btn ps-btn--danger ps-btn--sm">Delete</button>',
    );
    expect(await renderToHtml(<LinkButton href="javascript:alert(1)">x</LinkButton>)).toContain('href="about:blank#blocked"');
  });

  it('Input wires label, hint and error to the control', async () => {
    const out = await renderToHtml(<Input name="email" label="Email" type="email" hint="Work address" error="Required" required />);
    expect(out).toContain('<label class="ps-field__label" for="field-email">Email<span class="ps-field__required" aria-hidden="true"> *</span></label>');
    expect(out).toContain('id="field-email" required aria-invalid="true" aria-describedby="field-email-hint field-email-error"');
    expect(out).toContain('<p class="ps-field__error" id="field-email-error">Required</p>');
    expect(out).toContain('class="ps-field ps-field--invalid"');
  });

  it('Input without hint or error has no aria-describedby', async () => {
    const out = await renderToHtml(<Input name="q" label="Search" />);
    expect(out).not.toContain('aria-describedby');
    expect(out).not.toContain('aria-invalid');
  });

  it('Select marks the chosen option and escapes labels', async () => {
    const out = await renderToHtml(<Select name="role" label="Role" placeholder="Choose…" value="admin" options={[{ value: 'user', label: 'User' }, { value: 'admin', label: '<Admin>' }]} />);
    expect(out).toContain('<option value="">Choose…</option>');
    expect(out).toContain('<option value="admin" selected>&lt;Admin&gt;</option>');
  });

  it('Checkbox puts the label after the input', async () => {
    expect(await renderToHtml(<Checkbox name="tos" label="I agree" checked />)).toBe(
      '<div class="ps-check"><input type="checkbox" class="ps-check__input" name="tos" id="field-tos" value="on" checked><label class="ps-check__label" for="field-tos">I agree</label></div>',
    );
  });

  it('Table renders caption, headers, row headers and the empty state', async () => {
    type Row = { id: string; total: number };
    const columns = [
      { header: 'Order', cell: 'id' as const, rowHeader: true },
      { header: 'Total', cell: (r: Row) => `$${r.total}`, align: 'end' as const },
    ];
    const out = await renderToHtml(<Table caption="Orders" columns={columns} rows={[{ id: '<A1>', total: 5 }]} />);
    expect(out).toContain('<caption class="ps-table__caption">Orders</caption>');
    expect(out).toContain('<th scope="col">Order</th><th scope="col" class="ps-text-end">Total</th>');
    expect(out).toContain('<th scope="row">&lt;A1&gt;</th><td class="ps-text-end">$5</td>');
    const empty = await renderToHtml(<Table caption="Orders" captionHidden columns={columns} rows={[]} empty="No orders" />);
    expect(empty).toContain('<caption class="ps-visually-hidden">Orders</caption>');
    expect(empty).toContain('<td class="ps-table__empty" colspan="2">No orders</td>');
  });

  it('Pagination links pages, marks the current one and disables ends', async () => {
    const out = await renderToHtml(<Pagination page={1} pageCount={3} href={(p) => `/orders?page=${p}`} />);
    expect(out).toContain('<span aria-disabled="true">Previous</span>');
    expect(out).toContain('<a href="/orders?page=1" aria-current="page">1</a>');
    expect(out).toContain('<a rel="next" href="/orders?page=2">Next</a>');
    expect(await renderToHtml(<Pagination page={1} pageCount={1} href={() => '/'} />)).toBe('');
    expect(paginationWindow(10, 20)).toEqual([1, 'gap', 8, 9, 10, 11, 12, 'gap', 20]);
    expect(paginationWindow(2, 4)).toEqual([1, 2, 3, 4]);
  });

  it('Nav, Alert, Badge, Card, PageHeader and Stack', async () => {
    expect(await renderToHtml(<Nav label="Main" items={[{ href: '/', label: 'Home', current: true }, { href: '/orders', label: 'Orders' }]} />)).toBe(
      '<nav aria-label="Main" class="ps-nav ps-nav--horizontal"><ul><li><a href="/" aria-current="page">Home</a></li><li><a href="/orders">Orders</a></li></ul></nav>',
    );
    expect(await renderToHtml(<Alert tone="danger" title="Failed">Try again</Alert>)).toContain('role="alert"');
    expect(await renderToHtml(<Alert>Saved</Alert>)).toContain('role="status"');
    expect(await renderToHtml(<Badge tone="success">Paid</Badge>)).toBe('<span class="ps-badge ps-badge--success">Paid</span>');
    expect(await renderToHtml(<Card id="c" title="Usage">x</Card>)).toContain('<section id="c" aria-labelledby="c-title" class="ps-card"><header class="ps-card__header"><h2 id="c-title" class="ps-card__title">Usage</h2>');
    expect(await renderToHtml(<PageHeader title="Orders" description="All orders" />)).toContain('<h1 class="ps-page-header__title">Orders</h1>');
    expect(await renderToHtml(<Stack direction="row" gap="sm" as="ul" wrap>x</Stack>)).toBe('<ul class="ps-stack ps-stack--row ps-gap-sm ps-stack--wrap">x</ul>');
  });
});
