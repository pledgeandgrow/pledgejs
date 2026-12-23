// ESLint flat config for the PledgeStack monorepo.
// Uses typescript-eslint for parsing and the local pledgestack plugin for
// framework conventions. Non-type-aware rules only, to keep CI fast.
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import pledgePlugin from './packages/eslint-plugin-pledge/dist/index.js';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/out/**',
      '**/node_modules/**',
      '**/.pledge/**',
      '**/.pledge-cache/**',
      '**/coverage/**',
      '**/target/**',
      '**/*.d.ts',
      '**/*.min.js',
      // Codemod fixtures are before/after source samples (Next.js-style
      // input), not project code.
      'packages/cli/test/fixtures/codemods/**',
      // Generated from the Markdown by site/scripts/gen-content.mjs.
      'site/lib/generated/**',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    plugins: {
      pledge: pledgePlugin,
    },
    rules: {
      // PledgeStack framework conventions
      'pledge/no-default-export-in-page': 'error',
      'pledge/no-default-export-in-layout': 'error',
      'pledge/no-async-in-client-component': 'error',
      'pledge/no-use-client-in-server': 'error',
      'pledge/no-eval': 'error',
      'pledge/no-implied-eval': 'error',
      'pledge/no-new-func': 'error',
      'pledge/no-dangerously-set-inner-html': 'warn',
      'pledge/no-unsafe-fetch': 'warn',
      'pledge/no-secrets-in-client': 'error',

      // no-undef is redundant — the TypeScript compiler already catches
      // undefined identifiers (typescript-eslint recommendation).
      'no-undef': 'off',

      // Relaxed for a large existing codebase — tighten over time
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-empty-object-type': 'off',
      '@typescript-eslint/no-unsafe-function-type': 'off',
      '@typescript-eslint/no-wrapper-object-types': 'off',
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'prefer-const': 'warn',
      'no-useless-escape': 'warn',
    },
  },
  {
    // Toolkit starters (ROADMAP 83–85) set `rsc: true`: pages are server
    // components rendered by React 19 Fizz and only islands hydrate, so async
    // pages are the intended data-loading pattern there. The rule stays on
    // for every other (hydrated, non-RSC) page.
    files: [
      'packages/create-pledge-app/templates/dashboard/app/**/page.tsx',
      'packages/create-pledge-app/templates/ecommerce/app/**/page.tsx',
      // Its root layout reads the role, to show the admin links only to staff.
      'packages/create-pledge-app/templates/ecommerce/app/layout.tsx',
      'packages/create-pledge-app/templates/portal/app/**/page.tsx',
      // Their root layouts read the signed-in user, to show only the links the role may open.
      'packages/create-pledge-app/templates/dashboard/app/layout.tsx',
      'packages/create-pledge-app/templates/portal/app/layout.tsx',
      // Admin starter (ROADMAP-2 goal 168): its root layout loads the notification bell too.
      'packages/create-pledge-app/templates/admin/app/**/page.tsx',
      'packages/create-pledge-app/templates/admin/app/layout.tsx',
      // The case-study app (rsc: true; its layout reads the session).
      'examples/ops-console/app/**/page.tsx',
      'examples/ops-console/app/layout.tsx',
    ],
    rules: { 'pledge/no-async-in-client-component': 'off' },
  },
  {
    // ROADMAP-2 goal 139: app code (starters, fixtures) reads request inputs
    // only through validate() — the same reads UntrustedRequest makes type
    // errors. Framework internals (middleware helpers) are out of scope.
    files: ['packages/create-pledge-app/templates/*/app/**/*.{ts,tsx}', 'fixtures/**/app/**/*.{ts,tsx}', 'examples/*/app/**/*.{ts,tsx}'],
    rules: { 'pledge/no-unvalidated-input': 'error' },
  },
  {
    // SECURITY-100 #7 — streaming render paths must never write markup via
    // innerHTML/outerHTML/insertAdjacentHTML/document.write or
    // dangerouslySetInnerHTML: those sinks bypass every output encoder
    // (escapeJsonForScript, escapeHtml) that keeps streamed shells and RSC
    // payloads inside their <script> boundaries. Use textContent/setAttribute
    // or pre-escaped template strings instead.
    files: [
      'packages/core/src/render/stream.ts',
      'packages/core/src/render/rsc-stream.ts',
      'packages/core/src/render/streaming-metadata.ts',
      'packages/core/src/render/ppr.ts',
      'packages/core/src/render/rust-ppr.ts',
      'packages/core/src/render/hybrid-ssr.ts',
      'packages/core/src/render/rust-ssr.ts',
      'packages/core/src/render/rust-rsc.ts',
      'packages/core/src/render/flight.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "AssignmentExpression[left.property.name='innerHTML'], AssignmentExpression[left.property.name='outerHTML'], AssignmentExpression[left.type='MemberExpression'][left.computed=true][left.property.value='innerHTML'], AssignmentExpression[left.type='MemberExpression'][left.computed=true][left.property.value='outerHTML']",
          message: 'Streaming render paths must not assign innerHTML/outerHTML — emit pre-escaped markup or use textContent/setAttribute (SECURITY-100 #7).',
        },
        {
          selector: "CallExpression[callee.property.name='insertAdjacentHTML'], CallExpression[callee.object.name='document'][callee.property.name='write'], CallExpression[callee.object.name='document'][callee.property.name='writeln']",
          message: 'Streaming render paths must not call insertAdjacentHTML/document.write — emit pre-escaped markup instead (SECURITY-100 #7).',
        },
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: 'Streaming render paths must not use dangerouslySetInnerHTML — emit pre-escaped markup instead (SECURITY-100 #7).',
        },
      ],
    },
  },
  {
    // SECURITY-100 C-30 — auth package boundary: no eval / new Function /
    // non-literal require / non-literal dynamic import() anywhere in
    // packages/auth. eval and new Function are already banned repo-wide by
    // pledge/no-eval + pledge/no-new-func; this adds the specifier-level
    // rules so user-controlled input can never reach a loader. Literal
    // `import('ioredis')` stays allowed — drivers are loaded lazily by name.
    files: ['packages/auth/src/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "ImportExpression > :not(Literal)",
          message: 'auth/ must not dynamically import() non-literal specifiers — user-influenced specifiers are a code-injection surface (SECURITY-100 C-30).',
        },
        {
          selector: "CallExpression[callee.name='require'][arguments.0.type!='Literal']",
          message: 'auth/ must not require() non-literal specifiers (SECURITY-100 C-30).',
        },
        {
          selector: "CallExpression[callee.name='eval'], NewExpression[callee.name='Function'], CallExpression[callee.name='Function']",
          message: 'auth/ must not eval()/new Function() — the repo-wide pledge rules also ban this (SECURITY-100 C-30).',
        },
      ],
    },
  },
  {
    // CommonJS files (webpack loaders, configs)
    files: ['**/*.{cjs,js}'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
      },
    },
  },
);
