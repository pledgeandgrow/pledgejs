---
"pledgestack-auth": patch
---

`onPermissionsChanged`: a session issued in the same millisecond as the permission change is now refused too (the epoch comparison was `<`, so a same-millisecond session survived).
