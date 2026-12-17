# Hardened forms

`action({ protect })` and `<Form guard>` from `@pledgestack/kit` defend a form
against bots, spam, replays and injected fields. They use no third-party
CAPTCHA: nothing tracks your users, and nothing goes down with an outside
service.

## The layers

The server runs the checks cheapest first and stops at the first failure.

| Layer | What it does | What it stops |
|---|---|---|
| Rate limits and lockouts | Counts posts per IP and per account for each form. After repeated failures (refusals, 401, 403), the IP or account is locked out. | Credential stuffing, form flooding |
| Form token | Each render gets a signed, single-use, expiring token, bound to the browser (a hash of its CSRF cookie), the signed-in user, the action and the form's fields | Replays, double submits, tokens stolen from another session |
| Schema-only input | A field the token was not issued for is refused, not dropped | Mass assignment (`is_admin=true`) |
| Honeypot | A hidden field that people never see and bots fill | Most form bots |
| Minimum fill time | A post sooner after the render than a person could type is refused | Scripted posts |
| Proof of work | The browser finds a nonce whose SHA-256 has N leading zero bits before it sends | Spam at scale: each post costs CPU |
| Adaptive difficulty | Each doubling of recent failures from an IP or account adds 2 bits, up to a cap. Tokens issued before the increase are refused. | Bots that retry; people never notice |
| Upload checks | Magic-byte sniffing, size caps, refusal of active content, an optional scanner with a quarantine store (`createUploader`) | Polyglot files, PDFs with JavaScript, malware |
| Audit | The audit log records each refusal with its real reason (`meta.guard`). The client always gets the same message. | Probing: a bot learns nothing about which check failed |

## Presets

| Preset | For | Proof of work | Minimum fill time | Without JavaScript | Limits per minute (IP / account) | Lockout after |
|---|---|---|---|---|---|---|
| `default` | Forms behind a login | Off, turned on after failures | 0.8 s | Allowed | 60 / 30 | 20 failures |
| `public` | Contact and comment forms | 12 bits | 2 s | Allowed after 5 s, from IPs with no failures | 10 / 10 | 10 failures |
| `strict` | Sign-in, sign-up, password reset | 14 bits | 1.5 s | Refused | 10 / 5 | 5 failures |

Every value can be set on its own:
`protect: { preset: 'public', powBits: 14, rateLimit: { perIp: 5 } }`.
At 12 bits, a browser needs about 4,000 hashes, which takes tens of
milliseconds. At the 22-bit cap, it needs about 4 million, which takes
seconds.

## Server

<!-- docs-example-setup
import { action, defineSchema, f, memoryGuardStore } from '@pledgestack/kit';
-->
```ts
const Contact = defineSchema('contacts', { name: f.string({ min: 2 }), message: f.text() });

export const sendMessage = action(
  { name: 'contact.send', input: Contact, protect: { preset: 'public', store: memoryGuardStore() } },
  async (input) => ({ received: input.name }),
);

// In the page's loader: one guard per render.
const guard = await sendMessage.issueGuard({ csrfToken: 'the-csrf-token-of-this-page', ip: '203.0.113.9' });
console.log(guard.difficulty); // 12
```

Pass the client IP, resolved through `trustedProxies`, both when the page
issues the guard and when the route checks it: `clientIp()` from
`pledgestack/server` returns it in pages and route handlers alike
(`sendMessage.handleRequest(request, { user, ip: clientIp() })`). Without
it, only the per-account limits apply, and an IP with recent failures is
not given a harder puzzle.

Use the same `secret` (or `PLEDGE_SECRET`) on every instance. When the app
runs more than one instance, pass `store: redisGuardStore({ client })`, so
that used tokens and counters are visible to all of them. `client` is the
same adapter the rate limiter uses (`ioredisClient(redis)` or
`nodeRedisClient(redis)` from `pledgestack/server`). The default
`memoryGuardStore()` only works for a single process; in production it
prints a warning unless `PLEDGE_ALLOW_PROCESS_RATE_LIMIT=1` says the app
runs as one instance.

## Page

<!-- docs-example: compile-only — renders in a browser -->
<!-- docs-example-setup
import { Form } from '@pledgestack/kit/react';
import { defineSchema, f, type FormGuard } from '@pledgestack/kit';
const Contact = defineSchema('contacts', { name: f.string({ min: 2 }), message: f.text() });
declare const guard: FormGuard;
declare const csrfToken: string;
-->
```tsx
export const ContactPage = () => (
  <Form action="/actions/contact" schema={Contact} csrfToken={csrfToken} guard={guard} submitLabel="Send" />
);
```

`<Form guard>` renders the token and the honeypot. On submit, it solves the
puzzle and, if the person was faster than the minimum fill time (a
password manager, for example), waits out the rest before sending, so
people are never refused as bots. After each post, the response carries `nextGuard`, so
the next submit works without a reload. The honeypot uses the `hidden`
attribute, `aria-hidden` and `tabindex="-1"`, so screen readers and keyboard
users never reach it.

### Plain HTML forms

A form that posts without `<Form>`, such as the sign-in page that
`pledge add auth` generates, renders `<GuardFields guard={guard} grow="load" />`
inside its `<form>`. It renders the same hidden fields, and on submit it
solves the puzzle, fills in the answer and submits the form again.

`GuardFields` is a [vanilla sprout](../design/html-renderer-and-sprouts.md)
(no React), so it is the sign-in page's only JavaScript, about 2 KB:

```ts
// app/login/GuardFields.sprout.ts
import { vanillaSprout } from 'pledgestack/sprout';
import { guardFields } from '@pledgestack/kit/guard-fields';

export default vanillaSprout('GuardFields', guardFields);
```

Inside React code, `GuardFields` from `@pledgestack/kit/react` does the same
as a React component.

## Uploads

<!-- docs-example-setup
import { createUploader, memoryStorage } from '@pledgestack/kit';
-->
```ts
const uploader = createUploader({
  storage: memoryStorage(),
  quarantine: memoryStorage(),
  // Call your scanner here (ClamAV, a cloud scanning API). Return false or
  // { clean: false, reason } to refuse the file.
  scan: async ({ bytes }) => bytes.length > 0,
});
```

PDFs that contain `/JavaScript`, `/Launch`, embedded files or XFA are
refused (`active_content`) unless `allowActivePdf: true`, and so are images
that carry HTML, `<script>` or PHP. The PDF check is a heuristic, since
compressed object streams can hide names, so use `scan` when uploads come
from strangers.

## What it does not do

- It does not replace sign-in protections. Use `AccountLockoutManager` and
  `CredentialStuffingDetector` ([security.md](../security.md)) as well:
  they count failures across forms and across IP prefixes.
- Proof of work slows bots down; it does not stop a determined attacker
  with many machines. Rate limits and lockouts handle that case.
