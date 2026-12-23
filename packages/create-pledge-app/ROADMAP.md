# create-pledge-app roadmap: C1–C137

What a person meets in the first hour: the command, the nine starters, and the
check that keeps them working. Written for 0.3.0. The framework has its own
lists in the root of this repository.

**Rules** (the same as there):
- `[x]` only when it was verified; the proof is named on the goal.
- `[~]` when partly done: what is left is named.
- The same change in several starters is one goal.

**Where the list comes from** (2026-12-23): every template read, every starter
created, type-checked, built and used in a browser, at desktop and phone size.
C107–C127 come from an independent review of the result, C128–C137 from a second one.

Paths of tests are inside this package, `scripts/` is in the repository. "Seen
in a browser" means checked by hand, with no test to repeat it.

## A. The command (C1–C21)

C1. [x] **A mistyped starter is recognised.** `--template dashbord` only listed all names. *Done when:* the error suggests "dashboard"; everyday names such as "shop" lead to `ecommerce`. *Proof:* `src/cli-behaviour.test.ts`.
C2. [x] **`--template` without a name says so.** The error was `Unknown template ""`, or it took the next option for a name. *Done when:* the error says that the option needs a name and gives an example. *Proof:* `src/cli-behaviour.test.ts`.
C3. [x] **A mistyped option is recognised.** `--tempalte` was refused without a hint. *Done when:* the error suggests `--template`. *Proof:* `src/cli-behaviour.test.ts`.
C4. [x] **npm without `--` works.** `npm create pledge-app my-app --template blog` made the default app or refused two names, because npm keeps the options. *Done when:* the starter, package manager, git and install options are read back from npm, and the command says how to write it. *Proof:* `src/cli-behaviour.test.ts`.
C5. [x] **List the starters without starting.** Names were only in the help or the prompt. *Done when:* `--list` prints each starter with a description and creates nothing. *Proof:* `src/cli-behaviour.test.ts`.
C6. [x] **Look before creating.** Nobody could see what would be written. *Done when:* `--dry-run` prints exactly the files that a real run creates. *Proof:* `src/cli-behaviour.test.ts`.
C7. [x] **A folder in use is refused first.** All questions were asked before the refusal. *Done when:* the command stops before any question or request, and names what is in the way. *Proof:* `src/cli-behaviour.test.ts`.
C8. [x] **Names Windows cannot use are refused everywhere.** `con.app` and `NUL.txt` passed, and `node_modules` was accepted. *Done when:* all three are refused, and `console` is not. *Proof:* `src/cli-behaviour.test.ts`.
C9. [x] **An app never has the name of its own dependency.** A folder called `react` made a package that npm refuses to install. *Done when:* the package is called `react-app`. *Proof:* `src/cli-behaviour.test.ts`.
C10. [x] **Start in a repository made on GitHub.** A README.md or .gitignore in the folder stopped the command. *Done when:* the README is kept, the starter's is written as STARTER.md, and missing lines are added to .gitignore. *Proof:* `src/cli-behaviour.test.ts`.
C11. [x] **File errors in plain words.** A full disk or a missing permission printed a stack trace. *Done when:* the message says what is wrong and where; unexpected bugs keep their trace. *Proof:* `src/cli-behaviour.test.ts`.
C12. [x] **A failed start leaves nothing behind.** A half-copied app stayed on the disk. *Done when:* only what the command made is removed; files that were there stay as they were. *Proof:* `src/cli-behaviour.test.ts`.
C13. [x] **Offline is said, not hidden.** Without the registry, package.json asked for "latest" and nobody was told. *Done when:* a warning names the registry and what to do later. *Proof:* `src/cli-behaviour.test.ts`.
C14. [x] **A missing package manager is noticed first.** `--use-yarn` without yarn failed after the app was made. *Done when:* the command stops before creating anything and lists the ways on. *Proof:* `src/cli-behaviour.test.ts`.
C15. [x] **A failed install is a failure.** The command ended with success, so scripts went on. *Done when:* exit code 1, the app is kept, and the next steps start with the install. *Proof:* `src/cli-behaviour.test.ts`.
C16. [x] **Ctrl+C during the install.** The command died in the middle, without a word on what exists. *Done when:* exit code 130, a complete app, and a message that says so. *Proof:* `src/cli-behaviour.test.ts` (the signal is simulated).
C17. [x] **The truth about git.** "Initialized a git repository" was printed even without a commit. *Done when:* a repository without a commit is announced as such, with the likely reason. *Proof:* `src/cli-behaviour.test.ts`.
C18. [x] **No stray pnpm file.** npm, yarn and bun users got a pnpm-workspace.yaml. *Done when:* the file is written for pnpm only. *Proof:* `src/cli-behaviour.test.ts`.
C19. [x] **Inside another pnpm workspace.** A second workspace file cut the app off from the first. *Done when:* no file is written, and the command names the lines to add to the outer one. *Proof:* `src/cli-behaviour.test.ts`.
C20. [x] **A damaged package is noticed.** A file missing from the installed package gave a broken app. *Done when:* the check names the missing file and stops. *Proof:* `src/cli-behaviour.test.ts`.
C21. [x] **Exit codes and new options are documented.** They could only be found by trying. *Done when:* the package README describes `--list`, `--dry-run`, npm's `--` and the three exit codes. *Proof:* `README.md`, checked by reading.

## B. What every new app gets (C22–C27)

C22. [x] **A README for this app.** Every starter had the same few lines. *Done when:* it names the important files, things to try and the steps before going live, all per starter. *Proof:* `src/cli-behaviour.test.ts`: every file named exists.
C23. [x] **Instructions for coding assistants.** Assistants guessed commands and patterns. *Done when:* AGENTS.md holds the commands, the layout and the rules of the framework. *Proof:* `src/cli-behaviour.test.ts`.
C24. [x] **A test that runs.** There was no test to start from. *Done when:* `npm test` starts the app and checks its pages in all nine starters. *Proof:* run in all nine apps.
C25. [x] **`typecheck` as a script.** Types, routes and links were only checked by those who knew the command. *Done when:* `npm run typecheck` passes in every starter. *Proof:* `scripts/new-app-check.mjs`.
C26. [x] **Private files stay out of git.** Databases, uploads and `.env.production` could be committed. *Done when:* .gitignore covers them. *Proof:* `src/cli-behaviour.test.ts`.
C27. [x] **No JavaScript next to the sources.** Running `tsc` in an app wrote .js files all over it. *Done when:* tsconfig.json has `noEmit`. *Proof:* `src/cli-behaviour.test.ts`.

## C. Every page of every starter (C28–C43)

C28. [x] **Light and dark.** Most starters had only a dark theme, whatever the system said. *Done when:* both themes follow the system setting. *Proof:* `src/starter-pages.test.ts` and seen in a browser, desktop and phone size, light and dark.
C29. [x] **Text everyone can read.** White text on the accent colour, for example, was below 4.5:1. *Done when:* a test computes the contrast of the theme's text, badge and button colours in both themes. *Proof:* `src/starter-pages.test.ts`.
C30. [x] **Input borders that can be seen.** They were almost the colour of the page. *Done when:* the four starters with forms reach 3:1. *Proof:* `src/starter-pages.test.ts`.
C31. [x] **See where the keyboard is.** No starter styled the focus; the browser's thin ring was hard to see on the dark pages. *Done when:* every focusable element shows a ring. *Proof:* `src/starter-pages.test.ts` and seen in a browser, desktop and phone size, light and dark.
C32. [x] **Skip to the content.** Keyboard users passed the whole menu on every page. *Done when:* the first Tab offers a link that moves the focus to the main area. *Proof:* seen in a browser, desktop and phone size, light and dark.
C33. [x] **Less movement on request.** Smooth scrolling and hover effects ignored the system setting. *Done when:* they stop with `prefers-reduced-motion`. *Proof:* `src/starter-pages.test.ts`.
C34. [x] **Room on a phone.** Wide tables were cut off at the edge of the screen. *Done when:* no page scrolls sideways at 375 px; wide tables scroll in their own area, with the keyboard too. *Proof:* a crawl of every page of the nine apps.
C35. [x] **No accessibility errors.** The upload field of the portal had no label, for example. *Done when:* axe reports nothing on the starters' pages in both themes and sizes. *Proof:* a crawl of every page of the nine apps in development.
C36. [x] **Errors keep their secrets.** The error page printed the message, in production too. *Done when:* details show in development only; everyone gets a way to try again and a way home. *Proof:* seen in a browser, desktop and phone size, light and dark.
C37. [x] **Wrong addresses lead back.** The only heading was "404". *Done when:* the page has a title and a link to continue, inside the app's own frame. *Proof:* `scripts/new-app-check.mjs` and the starter's own `npm test`.
C38. [x] **Waiting is announced.** The loading text appeared without a word to screen readers. *Done when:* screen readers hear it. *Proof:* read in the code of the nine loading pages.
C39. [x] **Titles that tell pages apart.** Browser tabs and history showed one title for many pages. *Done when:* the pages of a starter have different titles. *Proof:* `src/starter-pages.test.ts`.
C40. [x] **Every link leads somewhere.** Nothing checked the links inside the starters. *Done when:* a test resolves each internal link and form address to a page or route. *Proof:* `src/starter-pages.test.ts`.
C41. [x] **No invented praise.** Sample pages quoted customers and numbers that do not exist. *Done when:* no testimonials or customer counts remain, and a test keeps them out. *Proof:* `src/starter-pages.test.ts`.
C42. [x] **Styles a person can change.** They were one line of minified CSS that beat every Tailwind class. *Done when:* it is readable, grouped and commented, and lives in layers that Tailwind classes win over. *Proof:* read in the nine files.
C43. [x] **Styled in production as well.** Starters whose pages send no browser code arrive without their stylesheet in a production build. *Done when:* the "starter is styled" check passes for all nine. *Proof:* `scripts/new-app-check.mjs`.

## D. default, blog, api, saas, portfolio (C44–C66)

C44. [x] **default: a page that helps.** The start page advertised the framework. *Done when:* it shows the first steps, with the files to open, and the useful commands. *Proof:* seen in a browser, desktop and phone size, light and dark.
C45. [x] **default: posts in one place.** The list and the page of a post each had their own copy. *Done when:* both read `app/posts.ts`. *Proof:* the starter's own `npm test`.
C46. [x] **default: a real title for each post.** All posts shared one title. *Done when:* each post has its own title and description, and is built ahead of time. *Proof:* seen in a browser, desktop and phone size, light and dark.
C47. [x] **default: a health check that tells no secrets.** `/api/health` published the framework, its version and the bundler. *Done when:* it answers `{"status":"ok"}`. *Proof:* the starter's own `npm test`.
C48. [x] **blog: a feed.** A blog without RSS. *Done when:* the feed exists and lists the posts, and pages announce it to feed readers. *Proof:* the starter's own `npm test`.
C49. [x] **blog: posts on the home page.** The home page only linked to the list. *Done when:* the three latest are there. *Proof:* seen in a browser, desktop and phone size, light and dark.
C50. [x] **blog: from post to post.** A post was a dead end. *Done when:* each leads to the next older and newer one. *Proof:* `src/starter-pages.test.ts`.
C51. [x] **blog: search engines know a post is a post.** No structured data. *Done when:* a post carries BlogPosting data with its date. *Proof:* seen in a browser, desktop and phone size, light and dark.
C52. [x] **blog: one place for its name.** It was repeated in every file. *Done when:* `app/site.ts` holds the name and description. *Proof:* the starter's own `npm test`.
C53. [x] **api: wrong queries are errors.** `?limit=abc` was silently ignored. *Done when:* 422 with a message for each wrong parameter. *Proof:* `src/starter-pages.test.ts`.
C54. [x] **api: search, filter and sort.** Lists could only be read in one order. *Done when:* `q`, `done` and `sort` work together. *Proof:* `src/starter-pages.test.ts`.
C55. [x] **api: links to the next page.** Clients had to compute addresses. *Done when:* a Link header names the previous and next page, with the same filters. *Proof:* `src/starter-pages.test.ts`.
C56. [x] **api: when something changed.** Items had no dates. *Done when:* `created_at` and `updated_at` are set by the server. *Proof:* the starter's own `npm test`.
C57. [x] **api: a description for tools.** There was no OpenAPI file. *Done when:* `/api/openapi` describes every endpoint, and the app's test calls each one. *Proof:* the starter's own `npm test`.
C58. [x] **api: errors are always JSON.** An unknown endpoint got the web page for wrong addresses. *Done when:* 404 as JSON. *Proof:* the starter's own `npm test`.
C59. [x] **api: documentation that can be used.** The page did not explain parameters or errors. *Done when:* it explains parameters, errors and limits, with commands to copy. *Proof:* seen in a browser, desktop and phone size, light and dark.
C60. [x] **saas: an honest sample.** The page sold a product with Stripe, OAuth and dashboards that the starter does not have. *Done when:* a clearly made-up product, with a note on what to replace. *Proof:* `src/starter-pages.test.ts` and seen in a browser, desktop and phone size, light and dark.
C61. [x] **saas: all texts in one file.** They were spread over the page. *Done when:* `app/content.ts` holds features, plans and questions. *Proof:* seen in a browser, desktop and phone size, light and dark.
C62. [x] **saas: common questions.** There was no place for them. *Done when:* it works without JavaScript and with the keyboard. *Proof:* seen in a browser, desktop and phone size, light and dark.
C63. [x] **saas: the session route works in development.** With pledgepack 0.6.0 it could not read its options from pledge.config.ts. *Done when:* both read `app/lib/session.ts`. *Proof:* the starter's own `npm test`.
C64. [x] **portfolio: clear placeholders.** Sample projects claimed "50+ components" and self-given skill levels. *Done when:* the person and the projects are marked as made up, in one file. *Proof:* seen in a browser, desktop and phone size, light and dark.
C65. [x] **portfolio: found as a person.** Search engines could not connect the page with its profiles. *Done when:* Person data with the name, job and profiles. *Proof:* seen in a browser, desktop and phone size, light and dark.
C66. [x] **portfolio: links with names.** Profile links were two-letter icons. *Done when:* they are words. *Proof:* seen in a browser, desktop and phone size, light and dark.

## E. dashboard (C67–C74)

C67. [x] **Totals that stay right.** Revenue was added up from the first 200 orders. *Done when:* the database adds up all of them. *Proof:* `src/starter-tools.test.ts`.
C68. [x] **One organisation's audit log.** It showed the events of every organisation. *Done when:* only its own events are listed. *Proof:* `src/starter-tools.test.ts`.
C69. [x] **A page for each order.** An order was only a table row. *Done when:* `/orders/<id>` shows it with its history and the refund button. *Proof:* seen in a browser, desktop and phone size, light and dark.
C70. [x] **Filter by status.** Orders could only be searched. *Done when:* customer and status filters have an address to share, and the overview links to them. *Proof:* seen in a browser, desktop and phone size, light and dark.
C71. [x] **Forms that answer.** The page asked to check the highlighted fields, and highlighted none. *Done when:* the page shows what was wrong at each field and keeps the values. *Proof:* `src/starter-tools.test.ts`.
C72. [x] **A confirmation after each change.** Nothing said that an order was created or refunded. *Done when:* a message appears once. *Proof:* `src/starter-tools.test.ts`.
C73. [x] **Switch roles with a click.** Trying another role meant editing a cookie. *Done when:* a switch at the top, which does not exist in production. *Proof:* `src/starter-tools.test.ts` (all four starters with roles).
C74. [x] **A menu that knows the role.** Everyone saw links that answered 403. *Done when:* only what the role may open is listed. *Proof:* seen in a browser, desktop and phone size, light and dark.

## F. ecommerce (C75–C84)

C75. [x] **Never sell more than there is.** Two buyers could both pay for the last item. *Done when:* stock is taken when the order is made, all lines or none. *Proof:* `src/starter-tools.test.ts`.
C76. [x] **Stock comes back.** A cancelled or expired payment kept the items. *Done when:* they are returned once. *Proof:* `src/starter-tools.test.ts`.
C77. [x] **Change the cart.** Lines could not be changed or removed. *Done when:* both work without JavaScript. *Proof:* `src/starter-tools.test.ts`.
C78. [x] **The cart empties after paying.** It stayed full. *Done when:* what was paid for leaves the cart, what was added since stays. *Proof:* `src/starter-tools.test.ts`.
C79. [x] **Told when stock runs short.** A quantity was lowered without a word. *Done when:* the cart names what changed, before anyone pays. *Proof:* seen in a browser, desktop and phone size, light and dark.
C80. [x] **Your orders.** A buyer lost the order when the tab closed. *Done when:* `/orders` lists them with their state. *Proof:* seen in a browser, desktop and phone size, light and dark.
C81. [x] **Staff change the stock.** It needed a database tool. *Done when:* a form on the products page, for those with the permission, in the audit log. *Proof:* `src/starter-tools.test.ts`.
C82. [x] **No test checkout in production.** The order was made, then the buyer landed on a test page that answered 404. *Done when:* checkout refuses before anything is ordered, and the message names what to set up. *Proof:* `src/starter-tools.test.ts`.
C83. [x] **Dates and pages in the order list.** The admin list had neither. *Done when:* both are there. *Proof:* seen in a browser, desktop and phone size, light and dark.
C84. [x] **A page for each product in search results.** Products shared one title. *Done when:* each has its own title, description and address; cart and orders are not indexed. *Proof:* seen in a browser, desktop and phone size, light and dark.

## G. portal (C85–C92)

C85. [x] **A home page with the next steps.** It was a welcome text. *Done when:* it lists the projects that wait for the client and those in progress. *Proof:* seen in a browser, desktop and phone size, light and dark.
C86. [x] **Staff open and manage projects.** Projects existed only as sample data. *Done when:* staff create them and change status and date; clients cannot. *Proof:* `src/starter-tools.test.ts`.
C87. [x] **Delete a file.** An upload was forever. *Done when:* it is removed from the storage and the list, only within its organisation and with permission. *Proof:* `src/starter-tools.test.ts`.
C88. [x] **Withdraw an invite.** A wrong address kept a working link. *Done when:* the link stops working. *Proof:* `src/starter-tools.test.ts`.
C89. [x] **A new invite replaces the old one.** Several links for one person worked at once. *Done when:* only the latest does. *Proof:* `src/starter-tools.test.ts`.
C90. [x] **Uploads explain a refusal.** A refused upload answered with raw JSON. *Done when:* the page names the rule: size, type or content. *Proof:* seen in a browser, desktop and phone size, light and dark.
C91. [x] **Images open from their link.** Signed links to .png files answer 404 in development. *Done when:* the starter's test uploads a picture and opens it. *Proof:* the starter's own `npm test`.
C92. [x] **Invites stay out of search engines.** The page address holds the secret. *Done when:* the page is marked noindex. *Proof:* read in the page's HTML.

## H. admin (C93–C98)

C93. [x] **Managers cannot make admins.** Whoever could change roles could give themselves every right. *Done when:* only an admin grants or changes the admin role. *Proof:* `src/starter-tools.test.ts`.
C94. [x] **Find people and tenants.** Long lists had neither search nor pages. *Done when:* both do, by address. *Proof:* seen in a browser, desktop and phone size, light and dark.
C95. [x] **Two tenants, two names.** A second tenant with the same name was accepted. *Done when:* 409, and 422 for a blank name, with a message on the page. *Proof:* `src/starter-tools.test.ts`.
C96. [x] **Feature flags that do something.** They changed nothing. *Done when:* one adds the audit export, one the 90-day window; each change is in the audit log. *Proof:* `src/starter-tools.test.ts`.
C97. [x] **Failed jobs for managers.** They got a retry button that answered 403. *Done when:* they see the list, and only those who may retry get the button. *Proof:* seen in a browser, desktop and phone size, light and dark.
C98. [x] **Settings that tell the truth.** A switch promised two-step sign-in that did not exist. *Done when:* the text says what it does and what is still to be connected. *Proof:* seen in a browser, desktop and phone size, light and dark.

## I. Checking all of it (C99–C106)

C99. [x] **All nine starters in one command.** The release check covered one starter at a time, and stopped at names it did not know. *Done when:* `--all` runs each in its own process and names those that failed. *Proof:* `scripts/new-app-check.mjs`.
C100. [x] **The starter as it comes.** The check changed the app first, which hid the missing stylesheet. *Done when:* the untouched app is tested, built and opened in production before anything is added. *Proof:* `scripts/new-app-check.mjs`.
C101. [x] **The first page a user adds.** In the four starters with roles a plain new page broke the production build. *Done when:* a page with nothing but a component builds and is styled in all nine. *Proof:* `scripts/new-app-check.mjs`.
C102. [x] **Tests next to an open dev server.** `npm test` failed while `npm run dev` was open. *Done when:* both run at the same time. *Proof:* `scripts/new-app-check.mjs`.
C103. [x] **Tests that always end.** On Windows a test run could hang, because its server was not stopped. *Done when:* the server is stopped in every case, and each request has a time limit. *Proof:* the nine test files, run in ``scripts/new-app-check.mjs``.
C104. [x] **A config that server code can read.** Eight starters imported their config helper from the main package, which a production build refuses in server code. *Done when:* all nine import `pledgestack/config`. *Proof:* `src/starter-pages.test.ts`.
C105. [x] **Check against an unreleased bundler.** It needed a change to a file of another package. *Done when:* `PLEDGEPACK_RANGE` replaces the version in the test app. *Proof:* `scripts/new-app-check.mjs`.
C106. [x] **Addresses that end like a file.** The bug with the portal's images could come back unseen. *Done when:* routes ending in .png, .css, .js and .pdf are asked in development and production. *Proof:* `scripts/new-app-check.mjs`.

## J. After the review (C107–C127)

C107. [x] **Files as large as promised.** The portal promised 10 MB, but the server stopped at 1 MB with a bare error. *Done when:* a 2 MB file uploads in development and production, and one of 10.5 MB gets the message on the page. (Above 11 MB the server itself still answers with a bare 413.) *Proof:* `templates/portal/tests/app.test.mjs`, `scripts/starter-auth-e2e.mjs`, `src/cli.test.ts`.
C108. [x] **`pledge add auth` fits every starter.** It left out files that existed, reported success, and saas and admin no longer worked. *Done when:* in all five starters whose README recommends it, it adds everything it needs and changes nothing. *Proof:* `src/cli-behaviour.test.ts`, `scripts/starter-auth-e2e.mjs`.
C109. [x] **`pledge add auth` says what is in the way.** A file with other content was skipped in silence. *Done when:* it writes nothing, ends with exit code 1 and names the missing exports and the clashing table; a second run adds no second migration. *Proof:* `packages/cli/src/commands/add.test.ts`.
C110. [x] **From the demo to real accounts.** "Add real sign-in" was one line, and nobody had tried it. *Done when:* the README has every step, and a script that follows it creates accounts, signs in and uses the app in production. *Proof:* `scripts/starter-auth-e2e.mjs`.
C111. [x] **One list of migrations.** Starters made their tables in code, so generated migrations clashed with them in a shared database. *Done when:* all tables are in `migrations/`, equal to the schemas, and one database holds them all. *Proof:* `src/starter-rules.test.ts`, `scripts/starter-auth-e2e.mjs`.
C112. [x] **Only operators see the platform.** The admin of any customer saw all tenants and jobs, and could create and retry. *Done when:* pages, routes, menu and overview need a permission that only members of the tenant `operator` get; tested with two customers. *Proof:* `src/starter-rules.test.ts`, `scripts/admin-e2e.mjs`, `scripts/starter-auth-e2e.mjs`.
C113. [x] **Paid means paid.** An order counted as paid as soon as the checkout ended, also when the money came days later or never. *Done when:* `payment_status` decides, and later success and failure are handled. *Proof:* `src/starter-rules.test.ts`.
C114. [x] **Refunds find their order.** The code read a field that refund events do not have, and took a part for the whole. *Done when:* the order is found by metadata or payment; a partial refund is shown as one, and the rest can be refunded. *Proof:* `src/starter-rules.test.ts`.
C115. [x] **Events in any order.** Repeated and late events were not considered. *Done when:* each change happens once, whatever the order. *Proof:* `src/starter-rules.test.ts`.
C116. [x] **Production starts empty.** Sample products and an invented admin were created in production. *Done when:* all tables are empty there, no job fails on purpose, and empty pages name the first step. *Proof:* `src/starter-rules.test.ts`, `scripts/starter-auth-e2e.mjs`.
C117. [x] **Staff can add products.** The shop had no page for it. *Done when:* a form for staff, which refuses double names and prices of zero. *Proof:* `src/starter-rules.test.ts`, `scripts/shop-e2e.mjs`.
C118. [x] **Large shops.** Products beyond the first 200 could not be bought, or seen. *Done when:* the cart asks for its own products, missing ones are reported, and the shop has pages. *Proof:* `src/starter-rules.test.ts`.
C119. [x] **Stock that cannot leak.** Stock was taken before the order was stored, and 20 products did not fit in an order. *Done when:* both happen or neither does, with 20 products. *Proof:* `src/starter-rules.test.ts`.
C120. [x] **Unpaid orders end.** Products of an abandoned checkout stayed reserved. *Done when:* they return after 35 minutes, without a restart or a message. *Proof:* `src/starter-rules.test.ts`.
C121. [x] **Stock levels do not overwrite sales.** A number counted before a sale replaced it. *Done when:* the change is refused, with both numbers. *Proof:* `src/starter-rules.test.ts`.
C122. [x] **One refund wins.** Two at the same moment both passed the check (dashboard). *Done when:* one statement checks and changes. *Proof:* `src/starter-rules.test.ts`.
C123. [x] **A fixed way back.** "Mark read" followed the address of the page before. *Done when:* it always leads to `/`. *Proof:* `src/starter-rules.test.ts`.
C124. [x] **The demo only where it was asked for.** It was on everywhere but in production, so also in staging. *Done when:* only `development` and `test` switch it on; no file compares with `production`. *Proof:* `src/starter-rules.test.ts`, `src/starter-tools.test.ts`.
C125. [x] **Lists that show everything.** The portal stopped at 100 or 200 rows without a word, and downloads had random names. *Done when:* lists have pages, and downloads keep their name, safely encoded. *Proof:* `src/starter-rules.test.ts`.
C126. [x] **One person per address.** Sam@Example.com and sam@example.com got two invites and two accounts. *Done when:* addresses are kept in lower case. *Proof:* `src/starter-rules.test.ts`, `scripts/starter-auth-e2e.mjs`.
C127. [x] **The check looks where users look.** It opened only a 404 page of the untouched app in production, and CI ran one starter. *Done when:* every page of the nine starters with its expected status, a form, the demo off, the packed command, and a failure when a build lists no routes; nine jobs side by side in CI. *Proof:* `scripts/new-app-check.mjs`, `scripts/starters-build.mjs`; the CI jobs have not run yet, because nothing was pushed.

## K. After the second review (C128–C137)

C128. [x] **Real sign-in in the real sandbox.** `pledge start` refused to make the folder of the database, and the tests had switched the sandbox off. *Done when:* the README's steps, a restart and an upload work with the sandbox on, and the app may write in `data/` only. *Proof:* `scripts/starter-auth-e2e.mjs`, `scripts/tutorial-e2e.mjs`, `scripts/resource-e2e.mjs`, `packages/kit/src/write-access.test.ts`.
C129. [x] **A failed database is tried again.** One failure stayed until a restart. *Done when:* the next request opens it. *Proof:* `src/starter-rules.test.ts`, `packages/cli/src/commands/add.test.ts`.
C130. [x] **The amount decides too.** Any completed payment marked an order as paid. *Done when:* amount and currency must match; a mismatch is not paid, and staff see it. *Proof:* `src/starter-rules.test.ts`.
C131. [x] **Oversold orders are visible.** *Done when:* they are at the top of `/admin/orders` and in the server log, until refunded. *Proof:* `src/starter-rules.test.ts`.
C132. [x] **Nothing to pay.** `no_payment_required` left an order waiting. *Done when:* it is paid if the order costs nothing, and goes to staff if not. *Proof:* `src/starter-rules.test.ts`.
C133. [x] **An account that moves, moves everywhere.** *Done when:* create-user also changes the admin starter's `members` row, and says that a restart ends open sessions. *Proof:* `packages/cli/src/commands/add.test.ts`, `scripts/starter-auth-e2e.mjs`.
C134. [x] **No empty values from `.env.example`.** *Done when:* variables without a value are comments. *Proof:* `src/cli.test.ts`.
C135. [x] **The Node version is named.** *Done when:* the README and the tool say 22.13, and the tool ends without a stack trace. *Proof:* `packages/cli/src/commands/add.test.ts`, `packages/kit/src/write-access.test.ts`.
C136. [x] **A missing page has a name.** The check compared numbers, so API routes could hide a missing page. *Done when:* it compares names. *Proof:* `src/app-pages.test.ts`, `scripts/new-app-check.mjs`.
C137. [x] **The contract job only reads.** *Done when:* its token has `contents: read`. *Proof:* `packages/shared/src/repo-invariants.test.ts`.
