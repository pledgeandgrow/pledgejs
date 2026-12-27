# Running as a Tor onion service

PledgeStack can serve an app as a Tor onion service, either alone or next to
its clearnet site. Onion mode fixes the things that usually go wrong when a web
app is put behind Tor.

```ts
// pledge.config.ts
export default defineConfig({
  siteUrl: 'https://shop.example',          // omit, or set to the onion address, for an onion-only app
  onion: {
    address: 'http://<56-character v3 address>.onion',
    listen: 3080,                           // or a unix socket path: '/run/shop/onion.sock'
  },
});
```

```
pledge onion torrc >> /etc/tor/torrc   # then reload Tor
pledge build                           # fails if a page loads anything from a clearnet host
pledge start
pledge qualify --no-js                 # every page works with JavaScript off
```

## What onion mode does

**A listener for Tor only.** Tor forwards to `127.0.0.1:<listen>` or a unix
socket, never a public interface. Requests on that listener get the onion
origin from the config, so CSRF and same-origin checks compare against
`http://….onion`. A clearnet site keeps its own listener and origin; the
origin is chosen by listener, never from the `Host` header. With `siteUrl` set
to the onion address, the app is onion-only and opens no other listener. A
clearnet site sends `Onion-Location` so Tor Browser offers the onion address.

**Rate limits per Tor circuit.** Every onion visitor connects from
127.0.0.1, so a limit keyed by IP address would put everyone in one bucket,
and one client could use it all up. `pledge onion torrc` sets
`HiddenServiceExportCircuitID haproxy`: Tor starts each connection with a
PROXY line that identifies its circuit, and rate limits, login lockouts and
WebSocket limits are kept per circuit. Connections without that line are
closed, because anything else reaching the port is not Tor. Session cookies
are never used as the key, since a client can forge a new one on every
request. A client can open new circuits, but each one costs a rendezvous, and
under load Tor's proof-of-work defense makes them more expensive. To turn
circuit IDs off, set `circuitIds: false`; all onion visitors then share one
bucket.

**Tor's own DoS defenses.** The torrc block also turns on introduction-point
rate limits, closes circuits that open too many streams, and enables client
proof-of-work (`HiddenServicePoWDefensesEnabled`, Tor 0.4.8 and later). The
queue rate and burst are derived from the app's `rateLimit`, or set with
`onion.pow`.

**Cookies over `http://….onion`.** Tor Browser treats onion addresses as
secure contexts and keeps `Secure` cookies on them, so sessions keep their
`__Host-` cookies and the action token is issued `Secure` on onion requests.

**Fewer identifying headers.** Onion responses carry no `Date` header (the
server's clock skew can link an onion service to its clearnet host), no
request IDs, and no framework headers. The `Server` and `X-Powered-By`
headers are removed on every response anyway.

**No clearnet loads.** A font, script, stylesheet or image fetched from a
clearnet host tells that host, and anyone watching it, when someone visits
the onion service. It also takes the request out of Tor through an exit
relay, and outside Tor Browser it can reveal the visitor's own address. With
`noClearnet` (the default):

- `pledge build` and `pledge onion check` fail when the app sources, `public/`
  or the client bundles load anything from a clearnet host. This covers
  `src`, `srcset`, stylesheet and icon `<link>`s, SVG images, form actions,
  meta refreshes, CSS `url()` and `@import`, `fetch`, `import()`, WebSockets
  and Markdown images. Links (`<a href>`) are not loads: visitors decide
  whether to follow them. Server bundles are not checked; what the server
  itself may reach is set by the egress allowlist (`pledge audit`).
- On onion responses, the Content-Security-Policy keeps only the app's own
  origin and onion hosts. Whatever the CSP config adds, an onion page cannot
  load from the clearnet.

**Works without JavaScript.** Tor Browser's "Safest" level turns JavaScript
off. PledgeStack renders on the server, and forms post to actions without
JavaScript. `pledge qualify --no-js --url <running app>` fetches every page
and fails on:

- blank pages;
- POST forms without an action;
- `javascript:` URLs and links to `#`;
- buttons outside forms;
- sprouts that render nothing on the server.

## Limits

- Onion mode covers the framework's side. The operator still runs Tor, keeps
  the service keys in `HiddenServiceDir` secret, and keeps the host's clock and
  logs from revealing more than the app does.
- Error pages are the app's own. Keep custom error pages free of host names
  and versions.
- With `circuitIds: false`, rate limits cannot tell onion visitors apart.
