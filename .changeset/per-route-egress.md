---
"pledgestack-server": minor
"pledgestack-cli": patch
---

`pledge start` now limits server `fetch` / `http(s).request` to the hosts granted in the matched route's own capabilities (manifest `routes[].capabilities`), not the union over the whole app. A route reaching another route's host gets an `EgressDeniedError` naming the route. Routes with a bare `net` grant stay unrestricted; `unsafe.egress: false` turns it off.
