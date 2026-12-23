/** Search box and page links of a list: plain links and a GET form, so every view has an address. */
export function SearchForm({ action, label, q }: { action: string; label: string; q: string }) {
  return (
    <form method="get" action={action} role="search" className="filters">
      <label>{label} <input type="search" name="q" defaultValue={q} /></label>
      <button type="submit" className="button">Search</button>
      {q && <a href={action}>Show all</a>}
    </form>
  );
}

export function Pager({ page, pageSize, total, href }: { page: number; pageSize: number; total: number; href: (page: number) => string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages === 1) return null;
  return (
    <nav aria-label="Pages" className="pager">
      {page > 1 && <a rel="prev" href={href(page - 1)}>Previous</a>}
      <span>Page {page} of {pages}</span>
      {page < pages && <a rel="next" href={href(page + 1)}>Next</a>}
    </nav>
  );
}
