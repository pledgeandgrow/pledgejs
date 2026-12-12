---
"pledgestack-server": minor
"pledgestack-cli": minor
---

`pledge build` writes a sha256 integrity record of the whole build output (signed with `PLEDGE_BUILD_SIGN_KEY` when set), and `pledge start --verify` refuses to serve when any file changed, went missing or was planted. Strict mode verifies automatically when the record exists; `PLEDGE_BUILD_TRUSTED_KEYS` pins the signer.
