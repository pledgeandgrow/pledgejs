# @pledgestack/secret

`Secret<T>` for PledgeStack: a value that throws on `toString`/`JSON.stringify`,
prints as `Secret(<label>)` in logs, and is only readable through `.reveal()`.

```ts
import { secretFromEnv } from '@pledgestack/secret';

const stripeKey = secretFromEnv('STRIPE_SECRET_KEY');
await stripe.charge({ apiKey: stripeKey.reveal(), ... });
```

`@pledgestack/secret` is a secret marker in the PledgeStack build policy: if a
module that imports it is reachable from a client bundle, `pledge build` fails
with `PP-SEC-001`. See `docs/security.md`.
