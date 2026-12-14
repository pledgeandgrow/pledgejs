---
"@pledgestack/kit": minor
---

Real-time subscriptions: `createRealtime()` gives a WebSocket route whose subscriptions are authenticated on every subscribe, permission-checked per channel and bound to the session's tenant; `publish(scope, channel, data)` reaches only that tenant. Browser client `connectRealtime()`.
