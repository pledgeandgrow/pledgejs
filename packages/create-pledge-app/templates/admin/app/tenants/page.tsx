import { loadTable, tableParams } from 'pledgestack/kit';
import { Form } from 'pledgestack/kit/react';
import { FlashMessage } from '../FlashMessage';
import { Pager, SearchForm } from '../ListTools';
import { csrfToken, PLATFORM, requireContext, tenants } from '../lib/app';
import { takeFlash } from '../lib/flash';
import { permissions } from '../lib/permissions';
import { Tenant } from '../lib/schema';

export const hydration = 'none';

export const metadata = { title: 'Tenants — Admin' };

const params = tableParams(['name'] as const, { pageSize: 50 });

/** Every customer, so for platform operators only. */
export default async function TenantsPage({ searchParams }: { searchParams?: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'tenants.read');
  const state = params.parse(searchParams ?? {});
  const { rows, total } = await loadTable(await tenants(), PLATFORM, { ...state, format: 'html' }, { searchFields: ['name'] });
  const flash = await takeFlash();
  return (
    <main id="main" tabIndex={-1} data-section="tenants">
      <h1>Tenants</h1>
      <FlashMessage flash={flash} />
      <SearchForm action="/tenants" label="Search tenants" q={state.q} />
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Tenants table">
        <table>
          <caption>Customer organisations ({total})</caption>
          <thead><tr><th scope="col">Organisation</th><th scope="col">Subscription</th><th scope="col">Id</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={3}>{state.q ? 'No tenant found.' : 'There are no tenants yet.'}</td></tr>}
            {rows.map((t) => <tr key={String(t.id)}><td>{String(t.name)}</td><td>{String(t.plan)}</td><td><code>{String(t.id)}</code></td></tr>)}
          </tbody>
        </table>
      </div>
      <Pager page={state.page} pageSize={state.pageSize} total={total} href={(page) => params.href('/tenants', { ...state, page })} />
      {permissions.can(ctx.user, 'tenants.manage') && (
        <section className="panel" aria-labelledby="new-tenant">
          <h2 id="new-tenant">New tenant</h2>
          <Form action="/api/tenants" schema={Tenant} csrfToken={await csrfToken()} errors={flash.errors} values={flash.values} submitLabel="Create tenant" />
        </section>
      )}
    </main>
  );
}
