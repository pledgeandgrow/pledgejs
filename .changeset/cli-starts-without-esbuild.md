---
"pledgestack": patch
---

The `pledge` CLI starts without esbuild installed again. Since esbuild became a dev dependency (goal 109), the CLI bundle still carried Vite, which imports esbuild at load time, so every command failed with `Cannot find package 'esbuild'`. Vite is now loaded from the app, only when `bundler: 'vite'` is set (it is the vite adapter's peer dependency).
