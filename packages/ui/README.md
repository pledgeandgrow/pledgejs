# pledgestack/ui

Accessible components for PledgeJS business apps. They render to plain
HTML and CSS on the server through `pledgestack/html`; nothing ships to the
browser as JavaScript.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/ui`.

## Install

```bash
pnpm add pledgestack
```

The components return `pledgestack/html` nodes, so use them in an app with
`render: 'html'` (pages and layouts), not inside React sprouts.

Import the styles once, for example in the root layout:

```tsx
import 'pledgestack/ui.css';
import { Button, Card, PageHeader, Table } from 'pledgestack/ui';
```

## Components

- Layout: `Stack`, `PageHeader`, `Card`, `Nav`, `Tabs`, `Breadcrumbs`, `SkipLink`, `VisuallyHidden`
- Actions: `Button`, `LinkButton`, `Menu`, `Dialog` with `DialogOpen` and `DialogClose`
- Feedback: `Badge`, `Alert`, `Progress`, `EmptyState`
- Forms: `Input`, `Textarea`, `Select`, `Checkbox`, `RadioGroup`, `CheckboxGroup`,
  `ErrorSummary` (links to each invalid field)
- Data: `Table` (columns can sort), `Facts`, `Stat`, `Pagination` (with `paginationWindow`)
- Disclosure: `Disclosure` (native `<details>`, no script)
- Helpers: `cx` joins class names, `breadcrumbData(items, siteUrl)` returns the structured data of a
  breadcrumb, `fieldIds` returns the ids that tie a field to its hint and error

`Dialog` is a native `<dialog>`. Browsers with command buttons (Chrome 135,
Firefox 144, Safari 26.2) open it as a modal; older ones open it as a popover.
Neither needs script.

Interactive pieces that need client JavaScript belong in a sprout
(`*.sprout.tsx`, React), not in this package.

## License

MIT
