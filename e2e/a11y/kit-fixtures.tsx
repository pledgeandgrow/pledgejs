/**
 * Server-rendered kit components for the accessibility suite
 * (ROADMAP-2 goal 194). Bundled by esbuild in kit-a11y.spec.ts; each entry
 * is one page holding one component as an app would render it.
 */
import { renderToString } from 'react-dom/server';
import { Chart, chartSeries } from '../../packages/kit/src/chart';
import { tableParams } from '../../packages/kit/src/data-table';
import { JobsDashboard } from '../../packages/kit/src/jobs-table';
import { Money } from '../../packages/kit/src/money';
import { NotificationBell } from '../../packages/kit/src/notification-bell';
import { ConfirmAction, DataTable, DropZone, Form, VirtualList } from '../../packages/kit/src/react';
import { defineSchema, f } from '../../packages/kit/src/schema';

const Contact = defineSchema('contacts', {
  id: f.id(),
  name: f.string({ min: 2 }),
  email: f.email().pii(),
  budget: f.money('EUR'),
  topic: f.enum(['sales', 'support'] as const),
  message: f.text().optional(),
  newsletter: f.boolean(),
});

const params = tableParams(['customer', 'total'] as const, { pageSize: 2 });
const columns = [
  { key: 'customer', label: 'Customer', sortable: true },
  { key: 'total', label: 'Total', sortable: true },
  { key: 'status', label: 'Status' },
];
const rows = [
  { id: 1, customer: 'Ada', total: '30.00 EUR', status: 'paid' },
  { id: 2, customer: 'Bob', total: '20.00 EUR', status: 'open' },
];
const chartRows = [
  { month: 'Jul', revenue: Money.of('1200.00', 'EUR'), orders: 12 },
  { month: 'Aug', revenue: Money.of('900.50', 'EUR'), orders: 9 },
  { month: 'Sep', revenue: Money.of('4200.00', 'EUR'), orders: 31 },
];

/** Component name → body HTML (inside <main>, after an <h1>). */
export const components: Record<string, () => string> = {
  Form: () => renderToString(<Form action="/submit" schema={Contact} csrfToken="tok123" submitLabel="Send" />),
  FormWithErrors: () => renderToString(
    <Form action="/submit" schema={Contact} csrfToken="tok123" submitLabel="Send" values={{ name: 'A' }} errors={{ name: 'Must be at least 2 characters' }} />,
  ),
  DataTable: () => renderToString(
    <DataTable columns={columns} rows={rows} total={5} state={params.parse('sort=total&dir=desc')} params={params} basePath="/table" rowKey="id" caption="Orders" exportable searchable columnPicker />,
  ),
  ConfirmAction: () => renderToString(<ConfirmAction action="/submit" csrfToken="tok123" phrase="delete acme" label="Delete workspace" />),
  Chart: () => renderToString(
    <Chart title="Revenue by month" valueLabel="EUR" series={[chartSeries(chartRows, { name: 'Revenue', x: 'month', y: 'revenue' }), chartSeries(chartRows, { name: 'Orders', x: 'month', y: 'orders' })]} />,
  ),
  JobsDashboard: () => renderToString(
    <JobsDashboard
      csrfToken="tok"
      retryAction="/submit"
      data={{
        counts: { pending: 0, running: 0, retrying: 0, failed: 1, done: 3 },
        deadLetters: [{ id: 'j1', name: 'email.send', status: 'failed', attempts: 5, maxAttempts: 5, lastError: 'SMTP timeout', runAt: 0, updatedAt: 0 }],
        retrying: [], running: [], recent: [],
      }}
    />,
  ),
  NotificationBell: () => renderToString(
    <NotificationBell
      items={[{ id: 'n1', tenantId: 't', userId: 'u', type: 'invoice', title: 'Invoice paid', body: 'Invoice 42 was paid', link: '/invoices/42', createdAt: 0, readAt: null }]}
      unread={1}
      markReadAction="/submit"
      csrfToken="tok"
    />,
  ),
  DropZone: () => renderToString(<DropZone onFiles={() => {}} accept="image/*" />),
  VirtualList: () => renderToString(
    <VirtualList items={Array.from({ length: 100 }, (_, i) => `Row ${i}`)} rowHeight={24} height={240} renderRow={(r) => <span>{r}</span>} />,
  ),
};

export function page(name: string): string {
  const body = components[name]();
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${name} — kit a11y</title></head><body><main><h1>${name}</h1>${body}</main></body></html>`;
}
