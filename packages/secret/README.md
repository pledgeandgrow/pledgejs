# pledgestack/secret

`Secret<T>` for PledgeJS: a value that refuses to be stringified, serialized or logged, and whose import fails the build when it reaches a client bundle.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/secret`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/secret`. Requires Node.js >= 20.

## Usage

```ts
import { secretFromEnv } from 'pledgestack/secret';

const stripeKey = secretFromEnv('STRIPE_SECRET_KEY'); // throws at boot if missing or empty

console.log(stripeKey);      // Secret(STRIPE_SECRET_KEY)
String(stripeKey);           // throws SecretLeakError
const raw = stripeKey.reveal(); // the only way to read the value
```

## API

- `Secret<T>`: `reveal()`, `map(fn)` (result stays secret), `equals(other)` (constant-time). `toString`, `toJSON`, `valueOf` and primitive conversion throw `SecretLeakError`. Node's `inspect` prints `Secret(<label>)`.
- `secret(value, label?)`, `isSecret(value)`, `secretFromEnv(name, env?)`.
- `redactSecrets(value)`: a deep copy with every `Secret` replaced by `'[REDACTED]'`, for loggers and error reporters.
- Rotation without restart: `await rotatingSecret(source, options?)` resolves to a `RotatingSecret` with `current()`, `accepted()` (current plus values replaced less than `overlapMs` ago), `reload()`, `keyring()` and `stop()`. Sources: `envSecretSource(name)`, `fileSecretSource(path)`. Options: `label`, `refreshMs` (default 60 s), `overlapMs` (default 24 h), `onRotate`, `onError`. When a refresh fails, the last good value stays and a warning is logged.

## Notes

The PledgePack build policy treats `pledgestack/secret` as a secret marker. If a module that imports it is reachable from a client entry, `pledge build` fails with `PP-SEC-001`.

`RotatingSecret.keyring()` matches the `keyring` option of `SessionManager` in `pledgestack/auth`.

## License

MIT
