---
"pledgestack-server": minor
"pledgestack": minor
---

Linux sandbox profile (ROADMAP goal 48): `pledge start --sandbox` (or `sandbox: 'landlock'` in the config) builds a Landlock/seccomp profile from the declared capabilities — read-only app and system paths, writable paths only for `fs:write:*` grants, the listen port as the only TCP bind, outbound TCP ports from `net:<host>`/`db` grants — and re-runs the server under `landrun` (Landlock fs + net rules) or `bwrap`. On non-Linux hosts or without a launcher it refuses to start instead of running unsandboxed. New `osSandboxProfile`, `osSandboxCommand`, `detectOsSandboxLauncher`, `systemdProperties`.
