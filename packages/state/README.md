# pledgestack-state

State management hooks for React: a tiny store with selectors, URL state, cross-tab sync, form state, optimistic updates, derived state, persistence (local/session storage), a global error boundary and devtools.

> Internal package of [PledgeStack](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/state`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/state`. Requires Node.js >= 20.

## Usage

```tsx
import { createStore, useStore } from 'pledgestack/state';

const counter = createStore({ initialState: { n: 0 } });

function Counter() {
  // useStore returns [selectedValue, setter]; the store also exposes getState/setState/subscribe/reset.
  const [n] = useStore(counter, (s) => s.n);
  return <button onClick={() => counter.setState((prev) => ({ n: prev.n + 1 }))}>{n}</button>;
}
```

## API

- `createStore`, `useStore`, `applySelectorUpdate`.
- `useUrlState`, `useCrossTabState`, `useFormState`, `useFormStatus`, `useOptimisticState`, `useDerived`.
- `usePersistentState`, `useSessionState`, `GlobalErrorBoundary`, `useGlobalError`, `StateDevtools`, `useDevtools`.

## License

MIT
