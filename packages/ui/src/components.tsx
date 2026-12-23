/** @jsxImportSource pledgestack-html */
/**
 * @pledgestack/ui: accessible components for business apps, rendered on the
 * server by pledgestack-html. Plain HTML and the classes in `ui.css`: no
 * JavaScript ships for any of these. Native elements first (`<details>`,
 * `<dialog>`, `<form>`); interactive widgets that need script come as sprouts.
 */
import type { Child, HtmlAttributes } from 'pledgestack-html';

/**
 * Props every component passes through to its root element. Its own type
 * rather than `Omit<HtmlAttributes, …>` (which an index signature would
 * flatten), and without `title`, which several components use for content.
 */
export interface Attrs {
  class?: string;
  id?: string;
  style?: HtmlAttributes['style'];
  children?: Child;
  [handler: `on${string}`]: never;
  [attribute: string]: unknown;
}

/** Joins class names, skipping empty ones. */
export function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}

// ── Actions ──────────────────────────────────────────────────────────────

export type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
export type Size = 'sm' | 'md' | 'lg';

export interface ButtonProps extends Attrs {
  variant?: Variant;
  size?: Size;
  type?: 'button' | 'submit' | 'reset';
}

/** A `<button>`; `type` defaults to `button` so it never submits a form by accident. */
export function Button({ variant = 'primary', size = 'md', type = 'button', class: extra, children, ...rest }: ButtonProps) {
  return <button {...rest} type={type} class={cx('ps-btn', `ps-btn--${variant}`, size !== 'md' && `ps-btn--${size}`, extra)}>{children}</button>;
}

export interface LinkButtonProps extends Attrs {
  href: string;
  variant?: Variant;
  size?: Size;
}

/** A link styled as a button (navigation, not an action). */
export function LinkButton({ href, variant = 'secondary', size = 'md', class: extra, children, ...rest }: LinkButtonProps) {
  return <a {...rest} href={href} class={cx('ps-btn', `ps-btn--${variant}`, size !== 'md' && `ps-btn--${size}`, extra)}>{children}</a>;
}

// ── Layout ───────────────────────────────────────────────────────────────

export interface StackProps extends Attrs {
  gap?: 'none' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  direction?: 'row' | 'column';
  align?: 'start' | 'center' | 'end' | 'stretch' | 'baseline';
  justify?: 'start' | 'center' | 'end' | 'between';
  wrap?: boolean;
  as?: 'div' | 'section' | 'ul' | 'ol' | 'nav' | 'header' | 'footer' | 'main';
}

/** Flex layout with a spacing scale. */
export function Stack({ gap = 'md', direction = 'column', align, justify, wrap, as: Tag = 'div', class: extra, children, ...rest }: StackProps) {
  return (
    <Tag
      {...rest}
      class={cx('ps-stack', `ps-stack--${direction}`, `ps-gap-${gap}`, align && `ps-align-${align}`, justify && `ps-justify-${justify}`, wrap && 'ps-stack--wrap', extra)}
    >
      {children}
    </Tag>
  );
}

export interface PageHeaderProps extends Attrs {
  title: Child;
  description?: Child;
  /** Buttons or links shown at the end of the header. */
  actions?: Child;
  /** Breadcrumbs or a back link above the title. */
  eyebrow?: Child;
}

/** The page's `<h1>` with an optional description and actions. */
export function PageHeader({ title, description, actions, eyebrow, class: extra, ...rest }: PageHeaderProps) {
  return (
    <header {...rest} class={cx('ps-page-header', extra)}>
      <div class="ps-page-header__text">
        {eyebrow ? <div class="ps-page-header__eyebrow">{eyebrow}</div> : null}
        <h1 class="ps-page-header__title">{title}</h1>
        {description ? <p class="ps-page-header__description">{description}</p> : null}
      </div>
      {actions ? <div class="ps-page-header__actions">{actions}</div> : null}
    </header>
  );
}

export interface CardProps extends Attrs {
  title?: Child;
  /** Heading level of the title (default 2). */
  level?: 2 | 3 | 4;
  actions?: Child;
  footer?: Child;
}

/** A bordered section; with a title it is labelled by its heading. */
export function Card({ title, level = 2, actions, footer, id, class: extra, children, ...rest }: CardProps) {
  const H = `h${level}` as 'h2';
  const headingId = title && id ? `${String(id)}-title` : undefined;
  return (
    <section {...rest} id={id} aria-labelledby={headingId} class={cx('ps-card', extra)}>
      {title || actions ? (
        <header class="ps-card__header">
          {title ? <H id={headingId} class="ps-card__title">{title}</H> : null}
          {actions ? <div class="ps-card__actions">{actions}</div> : null}
        </header>
      ) : null}
      <div class="ps-card__body">{children}</div>
      {footer ? <footer class="ps-card__footer">{footer}</footer> : null}
    </section>
  );
}

// ── Status ───────────────────────────────────────────────────────────────

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface BadgeProps extends Attrs {
  tone?: Tone;
}

export function Badge({ tone = 'neutral', class: extra, children, ...rest }: BadgeProps) {
  return <span {...rest} class={cx('ps-badge', `ps-badge--${tone}`, extra)}>{children}</span>;
}

export interface AlertProps extends Attrs {
  tone?: Tone;
  title?: Child;
}

/**
 * A message box. `danger` and `warning` use `role="alert"` (announced at
 * once); the others `role="status"`.
 */
export function Alert({ tone = 'info', title, class: extra, children, ...rest }: AlertProps) {
  const role = tone === 'danger' || tone === 'warning' ? 'alert' : 'status';
  return (
    <div role={role} {...rest} class={cx('ps-alert', `ps-alert--${tone}`, extra)}>
      {title ? <p class="ps-alert__title">{title}</p> : null}
      {children ? <div class="ps-alert__body">{children}</div> : null}
    </div>
  );
}

// ── Forms ────────────────────────────────────────────────────────────────

interface FieldShared {
  /** The control's `name`; also the base of its `id` unless `id` is given. */
  name: string;
  label: Child;
  hint?: Child;
  /** Validation message: marks the control `aria-invalid` and describes it. */
  error?: Child;
  required?: boolean;
  id?: string;
}

export function fieldIds(name: string, id: string | undefined, hint: unknown, error: unknown) {
  const base = id ?? `field-${name.replace(/[^A-Za-z0-9_-]/g, '-')}`;
  const describedBy = [hint ? `${base}-hint` : '', error ? `${base}-error` : ''].filter(Boolean).join(' ') || undefined;
  return { id: base, hintId: `${base}-hint`, errorId: `${base}-error`, describedBy };
}

function FieldFrame(props: { id: string; label: Child; required?: boolean; hint?: Child; hintId: string; error?: Child; errorId: string; children: Child; class?: string }) {
  return (
    <div class={cx('ps-field', props.error ? 'ps-field--invalid' : false, props.class)}>
      <label class="ps-field__label" for={props.id}>
        {props.label}
        {props.required ? <span class="ps-field__required" aria-hidden="true"> *</span> : null}
      </label>
      {props.children}
      {props.hint ? <p class="ps-field__hint" id={props.hintId}>{props.hint}</p> : null}
      {props.error ? <p class="ps-field__error" id={props.errorId}>{props.error}</p> : null}
    </div>
  );
}

export interface InputProps extends Attrs, FieldShared {
  type?: 'text' | 'email' | 'password' | 'number' | 'tel' | 'url' | 'search' | 'date' | 'datetime-local' | 'time' | 'month';
  value?: string | number;
  placeholder?: string;
  autocomplete?: string;
}

/** A labelled `<input>` with hint and error wired through `aria-describedby`. */
export function Input({ name, label, hint, error, required, id, type = 'text', class: extra, ...rest }: InputProps) {
  const ids = fieldIds(name, id, hint, error);
  return (
    <FieldFrame {...ids} label={label} hint={hint} error={error} required={required} class={extra}>
      <input {...rest} class="ps-input" type={type} name={name} id={ids.id} required={required} aria-invalid={error ? 'true' : undefined} aria-describedby={ids.describedBy} />
    </FieldFrame>
  );
}

export interface TextareaProps extends Attrs, FieldShared {
  value?: string;
  rows?: number;
  placeholder?: string;
}

export function Textarea({ name, label, hint, error, required, id, value, rows = 4, class: extra, ...rest }: TextareaProps) {
  const ids = fieldIds(name, id, hint, error);
  return (
    <FieldFrame {...ids} label={label} hint={hint} error={error} required={required} class={extra}>
      <textarea {...rest} class="ps-input ps-textarea" name={name} id={ids.id} rows={rows} required={required} aria-invalid={error ? 'true' : undefined} aria-describedby={ids.describedBy}>{value ?? ''}</textarea>
    </FieldFrame>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends Attrs, FieldShared {
  options: readonly SelectOption[];
  value?: string;
  /** A first, empty option ("Choose…"). */
  placeholder?: string;
}

export function Select({ name, label, hint, error, required, id, options, value, placeholder, class: extra, ...rest }: SelectProps) {
  const ids = fieldIds(name, id, hint, error);
  return (
    <FieldFrame {...ids} label={label} hint={hint} error={error} required={required} class={extra}>
      <select {...rest} class="ps-input ps-select" name={name} id={ids.id} required={required} aria-invalid={error ? 'true' : undefined} aria-describedby={ids.describedBy}>
        {placeholder !== undefined ? <option value="" selected={value === undefined || value === ''}>{placeholder}</option> : null}
        {options.map((o) => <option value={o.value} selected={o.value === value} disabled={o.disabled}>{o.label}</option>)}
      </select>
    </FieldFrame>
  );
}

export interface CheckboxProps extends Attrs, Omit<FieldShared, 'required'> {
  checked?: boolean;
  value?: string;
}

export function Checkbox({ name, label, hint, error, id, checked, value = 'on', class: extra, ...rest }: CheckboxProps) {
  const ids = fieldIds(name, id, hint, error);
  return (
    <div class={cx('ps-check', error ? 'ps-field--invalid' : false, extra)}>
      <input {...rest} type="checkbox" class="ps-check__input" name={name} id={ids.id} value={value} checked={checked} aria-invalid={error ? 'true' : undefined} aria-describedby={ids.describedBy} />
      <label class="ps-check__label" for={ids.id}>{label}</label>
      {hint ? <p class="ps-field__hint" id={ids.hintId}>{hint}</p> : null}
      {error ? <p class="ps-field__error" id={ids.errorId}>{error}</p> : null}
    </div>
  );
}

// ── Data ─────────────────────────────────────────────────────────────────

export interface Column<T> {
  /** Header text. */
  header: Child;
  /** Cell content: a key of the row, or a function of it. */
  cell: keyof T | ((row: T) => Child);
  align?: 'start' | 'end' | 'center';
  /** Marks the row-header column (`<th scope="row">`): usually the name or id. */
  rowHeader?: boolean;
  /** Makes the header a link that sorts by this column; `direction` is the current order, if any. */
  sort?: { href: string; direction?: 'ascending' | 'descending' };
}

export interface TableProps<T> extends Attrs {
  /** Visible caption, or pass `captionHidden` to keep it for screen readers only. */
  caption: Child;
  captionHidden?: boolean;
  columns: readonly Column<T>[];
  rows: readonly T[];
  /** Shown in one full-width row when `rows` is empty. */
  empty?: Child;
}

/** A data table with a caption, column headers and an empty state. */
export function Table<T>({ caption, captionHidden, columns, rows, empty = 'Nothing to show yet.', class: extra, ...rest }: TableProps<T>) {
  const cell = (row: T, col: Column<T>): Child => (typeof col.cell === 'function' ? col.cell(row) : (row[col.cell] as Child));
  return (
    <div class="ps-table-wrap">
      <table {...rest} class={cx('ps-table', extra)}>
        <caption class={captionHidden ? 'ps-visually-hidden' : 'ps-table__caption'}>{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th scope="col" aria-sort={c.sort?.direction} class={c.align ? `ps-text-${c.align}` : undefined}>
                {c.sort ? <a class="ps-table__sort" href={c.sort.href}>{c.header}</a> : c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td class="ps-table__empty" colspan={columns.length}>{empty}</td></tr>
          ) : (
            rows.map((row) => (
              <tr>
                {columns.map((c) => {
                  const Tag = c.rowHeader ? 'th' : 'td';
                  return <Tag scope={c.rowHeader ? 'row' : undefined} class={c.align ? `ps-text-${c.align}` : undefined}>{cell(row, c)}</Tag>;
                })}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export interface PaginationProps extends Attrs {
  /** Current page, from 1. */
  page: number;
  pageCount: number;
  /** URL of a page (keep the other search params). */
  href: (page: number) => string;
  label?: string;
}

/** Previous / page numbers / next as links: works without JavaScript. */
export function Pagination({ page, pageCount, href, label = 'Pagination', class: extra, ...rest }: PaginationProps) {
  if (pageCount <= 1) return null;
  const current = Math.min(Math.max(1, Math.trunc(page)), pageCount);
  const pages = paginationWindow(current, pageCount);
  return (
    <nav {...rest} aria-label={label} class={cx('ps-pagination', extra)}>
      <ul>
        <li>{current > 1 ? <a rel="prev" href={href(current - 1)}>Previous</a> : <span aria-disabled="true">Previous</span>}</li>
        {pages.map((p) =>
          p === 'gap' ? <li class="ps-pagination__gap" aria-hidden="true">…</li>
            : <li>{p === current ? <a href={href(p)} aria-current="page">{p}</a> : <a href={href(p)}>{p}</a>}</li>,
        )}
        <li>{current < pageCount ? <a rel="next" href={href(current + 1)}>Next</a> : <span aria-disabled="true">Next</span>}</li>
      </ul>
    </nav>
  );
}

/** Page numbers to show: first, last, and two around the current one, with gaps. */
export function paginationWindow(page: number, pageCount: number): (number | 'gap')[] {
  const keep = new Set([1, pageCount, page - 2, page - 1, page, page + 1, page + 2].filter((p) => p >= 1 && p <= pageCount));
  const sorted = [...keep].sort((a, b) => a - b);
  const out: (number | 'gap')[] = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push('gap');
    out.push(p);
  });
  return out;
}

// ── Navigation ───────────────────────────────────────────────────────────

export interface NavItem {
  href: string;
  label: Child;
  current?: boolean;
}

export interface NavProps extends Attrs {
  items: readonly NavItem[];
  label: string;
  orientation?: 'horizontal' | 'vertical';
}

/** A labelled list of links; the current one gets `aria-current="page"`. */
export function Nav({ items, label, orientation = 'horizontal', class: extra, ...rest }: NavProps) {
  return (
    <nav {...rest} aria-label={label} class={cx('ps-nav', `ps-nav--${orientation}`, extra)}>
      <ul>
        {items.map((item) => (
          <li><a href={item.href} aria-current={item.current ? 'page' : undefined}>{item.label}</a></li>
        ))}
      </ul>
    </nav>
  );
}

/** "Skip to content" link, first in the body. */
export function SkipLink({ href = '#main', children = 'Skip to content' }: { href?: string; children?: Child }) {
  return <a class="ps-skip-link" href={href}>{children}</a>;
}

/** Text only screen readers announce. */
export function VisuallyHidden({ children }: { children?: Child }) {
  return <span class="ps-visually-hidden">{children}</span>;
}

/**
 * A disclosure built on `<details>`: opens and closes with no JavaScript,
 * keyboard and screen-reader support included.
 */
export function Disclosure({ summary, open, class: extra, children, ...rest }: Attrs & { summary: Child; open?: boolean }) {
  return (
    <details {...rest} open={open} class={cx('ps-disclosure', extra)}>
      <summary>{summary}</summary>
      <div class="ps-disclosure__body">{children}</div>
    </details>
  );
}
