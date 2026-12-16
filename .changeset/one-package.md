---
"pledgestack": minor
"create-pledge-app": minor
---

`pledgestack` is the only framework package on npm. The app toolkit and the
other add-ons ship inside it as subpaths: `pledgestack/kit` (with
`pledgestack/kit/react` and `pledgestack/kit/chart`), `pledgestack/secret`,
`pledgestack/ui` (styles: `pledgestack/ui.css`), `pledgestack/mdx`,
`pledgestack/content` and `pledgestack/eslint-plugin`. Replace
`@pledgestack/kit`, `@pledgestack/secret`, `@pledgestack/ui`,
`pledgestack-mdx`, `pledgestack-content` and `pledgestack-eslint-plugin`
imports with those, and drop the packages from `package.json`. Toolkit
starters from `create-pledge-app` now depend on `pledgestack` alone.
