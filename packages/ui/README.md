# pledgestack/ui

Accessible components for PledgeStack business apps. They render to plain
HTML and CSS on the server through `pledgestack-html`; nothing ships to the
browser as JavaScript.

> Internal package of [PledgeStack](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/ui`.

```bash
pnpm add pledgestack/ui
```

The components return `pledgestack-html` nodes, so use them in an app with
`render: 'html'` (pages and layouts), not inside React sprouts.

Import the styles once, for example in the root layout:

```tsx
import 'pledgestack/ui.css';
import { Button, Card, PageHeader, Table } from 'pledgestack/ui';
```

## Components

- Layout: `Stack`, `PageHeader`, `Card`, `Nav`, `SkipLink`, `VisuallyHidden`
- Actions: `Button`, `LinkButton`
- Feedback: `Badge`, `Alert`
- Forms: `Input`, `Textarea`, `Select`, `Checkbox`
- Data: `Table`, `Pagination` (with `paginationWindow`)
- Disclosure: `Disclosure` (native `<details>`, no script)
- `cx` joins class names.

Interactive pieces that need client JavaScript belong in a sprout
(`*.sprout.tsx`, React), not in this package.

## License

MIT
