---
"pledgestack": patch
"pledgestack-core": patch
"pledgestack-shared": minor
"pledgestack-client": patch
"pledgestack-server": patch
"pledgestack-bundler-pledgepack": patch
---

Routing, Windows and client navigation fixes:

- **Route groups:** `(shop)/layout.tsx` wraps only the pages under `(shop)`. Groups were dropped from the path the layout tree was built from, so every group's layout wrapped every page. Routes now carry their source directory (`ResolvedRoute.dir`, groups included); both `getLayoutChain`s walk it. Generated client route maps key layouts and other per-directory conventions by directory (`layout:/(shop)`) and give each page its `dir`, so two groups' layouts no longer overwrite each other and the client renders the server's chain.
- **Parallel slots:** `dashboard/@modal/page.tsx` is no longer registered as a route at `/dashboard` (it replaced the dashboard page), and a layout finds its slots whatever order directories are scanned in. Slot files are left out of client route maps.
- **Windows:** `pledge init` and `pledge upgrade` ran npm/pnpm/yarn `.cmd` shims without a shell, which Node refuses (`EINVAL`) since the CVE-2024-27980 fix. They now run through `cmd.exe /d /s /c` with arguments restricted to plain characters (`pmInvocation`).
- **Client navigation:** `useRouter().params` follows navigation; `navigate(to, { scroll: false })` keeps the scroll position (it scrolled to the top) and a new page starts at the top. A page whose `#__pledge_root__` React owns (full-page hydration) navigates with a page load instead of swapping the root's HTML under React; HTML pages with sprouts keep the fast swap.
