---
"create-pledge-app": minor
---

Shop starter (ROADMAP-2 goal 180): checkout goes through the payment provider's hosted page — in test mode by default, a local stand-in with no account, keys or network that confirms payments and refunds through the same signed webhook a real provider calls. New order confirmation page (visible to the browser that placed the order, and to staff), an admin orders list with full refunds (`orders.refund`, confirmed by the `charge.refunded` webhook), and every page is server-rendered (`hydration = 'none'`). The old `/checkout/dev` page is gone; `devProvider` is now `testModeProvider`.
