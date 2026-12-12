import { defineConfig } from 'pledgestack';

export default defineConfig({
  bundler: 'vite',
  appDir: 'app',
  security: { csp: true },
});
