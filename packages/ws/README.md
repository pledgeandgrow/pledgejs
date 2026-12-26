# pledgestack-ws

WebSocket route handlers for PledgeJS, with broadcast, topic pub/sub, per-connection authentication and rate limiting.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/ws`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/ws`. Requires Node.js >= 20.

## Usage

```ts
import { createAuthenticatedWSRoute } from 'pledgestack/ws';

const chat = createAuthenticatedWSRoute(
  {
    onOpen(ws) {
      ws.send('Welcome to the chat!');
    },
    onMessage(ws, msg) {
      if (msg.type === 'text') ws.broadcast(msg.data as string, true);
    },
  },
  { authenticate: (headers) => verifyToken(headers.authorization) }, // returns a user id or null
);

// app/ws/chat/route.ts — `pledge dev` and `pledge start` serve it at /ws/chat
export default chat;
```

A route file under `app/ws/` whose default export has `onOpen`, `onMessage`, `onClose` or `onError` is served at its path. When you run the Node server yourself, you can also pass routes directly: `startNodeServer({ config, wsRoutes: { '/ws/chat': chat } })`.

## API

- `defineWebSocketRoute({ onOpen, onMessage, onClose, onError })`: types a route handler.
- `createAuthenticatedWSRoute(handler, config)`: wraps a handler with authentication and a per-connection rate limit. Config: `authenticate(headers, query)`, `rateLimitPerSecond` (default 10), `rateLimitBurst` (default 20), `maxMessageBytes` (default 1 MiB), `authFailureCode` (default 4001), `authFailureReason`.
- `extractWSToken(headers, query)`, `getWSUserId(ws, connections?)`, `RateLimiter`.
- `PledgeWebSocket`: `id`, `send`, `sendBinary`, `close`, `broadcast`, `broadcastBinary`, `subscribe`, `unsubscribe`, `publish`, `meta` (`url`, `headers`, `query`).
- `WSRoom`: a bounded client and topic registry (`maxClients` and `maxTopicSize` default to 10,000).
- `compressMessage`, `decompressMessage`, `generateConnectionId`.

## Notes

The Node server resolves `app/ws/<name>/route.ts` on upgrade for `/ws/*` paths; the `wsRoutes` option of `startNodeServer` registers extra routes by pathname. The `ws` package is bundled in `pledgestack`, so there is nothing else to install. A browser on another origin is refused unless that origin is in `cors.origins`. `websocketPlugin()` is exported but does nothing yet.

## License

MIT
