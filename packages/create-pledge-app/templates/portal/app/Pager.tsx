/** Links to the other pages of a long list; nothing when there is only one. */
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
