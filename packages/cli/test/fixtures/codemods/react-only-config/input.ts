import { defineConfig } from 'pledgestack';

export default defineConfig({
  framework: 'pledge',
  bundler: 'webpack',
  cargo: {
    workspace: './native',
    features: ['simd', "fast-math"],
    profile: { opt: 3, note: 'keep } braces, in strings' },
  },
  // Kept: everything that is still valid.
  output: 'standalone',
  rsc: true,
});
