/** `pledge doctor`: role rules that do not see pages behind a language prefix. */
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';
import type { Diagnostic } from './doctor';
import { appSources, withoutComments } from './doctor-scaling';

/**
 * Warns about `new RBACManager()` without `locales` in an app with languages
 * in its paths: `/de/admin` then has no rule. Only calls whose options can be
 * read here are judged, not a variable or a spread.
 */
export function checkRbacLocales(config: Pick<PledgeConfig, 'i18n' | 'rootDir' | 'appDir' | 'middlewarePath'>, diags: Diagnostic[]): void {
  if (!config.i18n?.locales?.length) return;
  for (const file of appSources(config.rootDir, config.appDir || 'app', config.middlewarePath)) {
    const text = withoutComments(readFileSync(file, 'utf8'));
    if (!/\bRBACManager\b[^;]*\bfrom\s*['"]pledgestack[/-]auth['"]/.test(text)) continue;
    const calls = [...text.matchAll(/\bnew\s+RBACManager\s*\(\s*(\{[^{}]*\})?\s*,?\s*\)/g)];
    if (!calls.some(([, options = '']) => !/\blocales\b|\.\.\./.test(options))) continue;
    diags.push({
      level: 'warning', category: 'Auth',
      message: `${relative(config.rootDir, file).replaceAll('\\', '/')}: RBACManager does not know the app's languages, so a rule for /admin does not cover /${config.i18n.locales[config.i18n.locales.length - 1]}/admin`,
      fix: `new RBACManager({ locales: ${JSON.stringify(config.i18n.locales)} })`,
    });
  }
}
