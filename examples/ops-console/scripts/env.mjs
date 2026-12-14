/**
 * Reads `.env` (or, for local runs and tests, `.env.example`) into a plain
 * object. Only KEY=value lines; no interpolation, no shell.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} text @returns {Record<string, string>} */
export function parseEnv(text) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

export function loadAppEnv(root = APP_ROOT) {
  const file = existsSync(join(root, '.env')) ? '.env' : '.env.example';
  return { file, env: parseEnv(readFileSync(join(root, file), 'utf8')) };
}
