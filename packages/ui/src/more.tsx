/** @jsxImportSource pledgestack-html */
import type { Child } from 'pledgestack-html';
import { Button, cx, fieldIds, type Attrs, type NavItem, type Size, type Variant } from './components';

// ── Dialog ───────────────────────────────────────────────────────────────

export interface DialogProps extends Attrs {
  /** Named by `DialogOpen` and `DialogClose`. */
  id: string;
  title: Child;
  /** Buttons at the end, e.g. a `DialogClose` and the confirming one. */
  footer?: Child;
  closeLabel?: string;
}

/**
 * A native `<dialog>`: Escape closes it, focus moves in and back, and the
 * page behind is inert while it is modal. Opened by `DialogOpen`, no script.
 */
export function Dialog({ id, title, footer, closeLabel = 'Close', class: extra, children, ...rest }: DialogProps) {
  return (
    <dialog {...rest} id={id} popover="auto" aria-labelledby={`${id}-title`} class={cx('ps-dialog', extra)}>
      <header class="ps-dialog__header">
        <h2 id={`${id}-title`} class="ps-dialog__title">{title}</h2>
        <DialogClose dialog={id} variant="ghost" size="sm" aria-label={closeLabel}>✕</DialogClose>
      </header>
      <div class="ps-dialog__body">{children}</div>
      {footer ? <footer class="ps-dialog__footer">{footer}</footer> : null}
    </dialog>
  );
}

export interface DialogButtonProps extends Attrs {
  /** The `id` of the dialog. */
  dialog: string;
  variant?: Variant;
  size?: Size;
}

/** Opens a `Dialog`. Browsers without command buttons use the popover attributes instead. */
export function DialogOpen({ dialog, ...rest }: DialogButtonProps) {
  return <Button {...rest} type="button" command="show-modal" commandfor={dialog} popovertarget={dialog} popovertargetaction="show" aria-haspopup="dialog" />;
}

export function DialogClose({ dialog, variant = 'secondary', ...rest }: DialogButtonProps) {
  return <Button {...rest} variant={variant} type="button" command="close" commandfor={dialog} popovertarget={dialog} popovertargetaction="hide" />;
}

// ── Menu ─────────────────────────────────────────────────────────────────

export type MenuItem =
  | { label: Child; href: string; danger?: boolean }
  /** Submits a form; `form` is its id, `name` and `value` are sent with it. */
  | { label: Child; form: string; name?: string; value?: string; danger?: boolean };

export interface MenuProps extends Attrs {
  label: Child;
  items: readonly MenuItem[];
}

/** A button that shows a list of links and form actions. Tab moves through them like through any list. */
export function Menu({ label, items, class: extra, ...rest }: MenuProps) {
  return (
    <details {...rest} class={cx('ps-menu', extra)}>
      <summary class="ps-btn ps-btn--secondary">{label}</summary>
      <ul class="ps-menu__list">
        {items.map((item) => (
          <li>
            {'href' in item
              ? <a href={item.href} class={item.danger ? 'ps-menu__danger' : undefined}>{item.label}</a>
              : <button type="submit" form={item.form} name={item.name} value={item.value} class={item.danger ? 'ps-menu__danger' : undefined}>{item.label}</button>}
          </li>
        ))}
      </ul>
    </details>
  );
}

// ── Finding the way ──────────────────────────────────────────────────────

export interface Crumb { label: string; href: string }

/** The way from the home page to this one. The last entry is the current page. */
export function Breadcrumbs({ items, label = 'Breadcrumb', class: extra, ...rest }: Attrs & { items: readonly Crumb[]; label?: string }) {
  return (
    <nav {...rest} aria-label={label} class={cx('ps-breadcrumbs', extra)}>
      <ol>
        {items.map((item, i) => (
          <li>{i === items.length - 1 ? <span aria-current="page">{item.label}</span> : <a href={item.href}>{item.label}</a>}</li>
        ))}
      </ol>
    </nav>
  );
}

/** The same crumbs for search engines: `metadata.structuredData = breadcrumbData(crumbs, siteUrl)`. */
export function breadcrumbData(items: readonly Crumb[], siteUrl: string): Record<string, unknown> {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({ '@type': 'ListItem', position: i + 1, name: item.label, item: new URL(item.href, siteUrl).href })),
  };
}

/** Views of one thing, each at its own address (`?tab=history`), so a tab can be shared and works without script. */
export function Tabs({ items, label, class: extra, ...rest }: Attrs & { items: readonly NavItem[]; label: string }) {
  return (
    <nav {...rest} aria-label={label} class={cx('ps-tabs', extra)}>
      <ul>{items.map((item) => <li><a href={item.href} aria-current={item.current ? 'page' : undefined}>{item.label}</a></li>)}</ul>
    </nav>
  );
}

// ── Forms ────────────────────────────────────────────────────────────────

export interface Choice { value: string; label: Child; hint?: Child; disabled?: boolean }

interface ChoicesProps extends Attrs {
  name: string;
  /** The question; read before each choice by screen readers. */
  label: Child;
  options: readonly Choice[];
  hint?: Child;
  error?: Child;
  id?: string;
}

function Choices(props: ChoicesProps & { type: 'radio' | 'checkbox'; chosen: readonly string[]; required?: boolean }) {
  const { type, chosen, name, label, options, hint, error, id, required, class: extra, children: _, ...rest } = props;
  const ids = fieldIds(name, id, hint, error);
  return (
    <fieldset {...rest} id={ids.id} aria-describedby={ids.describedBy} class={cx('ps-choices', error ? 'ps-field--invalid' : false, extra)}>
      <legend>{label}{required ? <span class="ps-field__required" aria-hidden="true"> *</span> : null}</legend>
      {hint ? <p class="ps-field__hint" id={ids.hintId}>{hint}</p> : null}
      {error ? <p class="ps-field__error" id={ids.errorId}>{error}</p> : null}
      {options.map((o, i) => {
        const own = `${ids.id}-${i + 1}`;
        return (
          <div class="ps-check">
            <input type={type} class="ps-check__input" name={name} id={own} value={o.value} checked={chosen.includes(o.value)} disabled={o.disabled} required={type === 'radio' && required ? true : undefined}
              aria-invalid={error ? 'true' : undefined} aria-describedby={o.hint ? `${own}-hint` : undefined} />
            <label class="ps-check__label" for={own}>{o.label}</label>
            {o.hint ? <p class="ps-field__hint" id={`${own}-hint`}>{o.hint}</p> : null}
          </div>
        );
      })}
    </fieldset>
  );
}

/** One choice out of a few. */
export function RadioGroup({ value, ...rest }: ChoicesProps & { value?: string; required?: boolean }) {
  return <Choices {...rest} type="radio" chosen={value === undefined ? [] : [value]} />;
}

/** Any number of choices, sent as repeated `name` fields. */
export function CheckboxGroup({ values = [], ...rest }: ChoicesProps & { values?: readonly string[] }) {
  return <Choices {...rest} type="checkbox" chosen={values} />;
}

/**
 * What to put at the top of a form that came back with errors: every message
 * as a link to its field. Focus lands on it, so nobody has to search. `errors`
 * maps field names to messages.
 */
export function ErrorSummary({ errors, title = 'There is a problem', class: extra, ...rest }: Attrs & { errors: Readonly<Record<string, string | readonly string[] | undefined>>; title?: Child }) {
  const list = Object.entries(errors).flatMap(([name, messages]) => [messages ?? []].flat().slice(0, 1).map((message) => ({ name, message })));
  if (list.length === 0) return null;
  return (
    <div {...rest} role="alert" tabindex={-1} autofocus class={cx('ps-error-summary', extra)}>
      <h2 class="ps-error-summary__title">{title}</h2>
      <ul>{list.map(({ name, message }) => <li><a href={`#${fieldIds(name, undefined, null, null).id}`}>{message}</a></li>)}</ul>
    </div>
  );
}

// ── Showing data ─────────────────────────────────────────────────────────

/** How far something is. Without `value` it is under way, with no known end. */
export function Progress({ label, value, max = 100, text, id, class: extra, ...rest }: Attrs & { label: Child; id: string; value?: number; max?: number; text?: string }) {
  const part = value === undefined ? undefined : Math.min(Math.max(0, value), max);
  return (
    <div {...rest} class={cx('ps-progress', extra)}>
      <label for={id}>{label}</label>
      {part === undefined ? null : <span class="ps-progress__value">{text ?? `${Math.round((part / max) * 100)}%`}</span>}
      <progress id={id} max={max} value={part} />
    </div>
  );
}

/** Names and values of one thing: a `<dl>`. */
export function Facts({ items, class: extra, ...rest }: Attrs & { items: readonly { name: Child; value: Child }[] }) {
  return <dl {...rest} class={cx('ps-facts', extra)}>{items.flatMap((item) => [<dt>{item.name}</dt>, <dd>{item.value}</dd>])}</dl>;
}

/** One number that matters, with what it is and how it moved. */
export function Stat({ label, value, change, class: extra, ...rest }: Attrs & { label: Child; value: Child; change?: Child }) {
  return (
    <dl {...rest} class={cx('ps-stat', extra)}>
      <dt>{label}</dt>
      <dd class="ps-stat__value">{value}</dd>
      {change ? <dd class="ps-stat__change">{change}</dd> : null}
    </dl>
  );
}

/** Says that there is nothing yet, and what to do about it. */
export function EmptyState({ title, action, level = 2, class: extra, children, ...rest }: Attrs & { title: Child; action?: Child; level?: 2 | 3 | 4 }) {
  const H = `h${level}` as 'h2';
  return (
    <div {...rest} class={cx('ps-empty', extra)}>
      <H class="ps-empty__title">{title}</H>
      {children ? <p class="ps-empty__text">{children}</p> : null}
      {action}
    </div>
  );
}
