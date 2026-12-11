import { describe, it, expect, beforeEach } from 'vitest';
import { viteDevWarning, resetViteDevWarningForTests, VITE_DEV_END_DATE } from './dev';

describe('viteDevWarning (ROADMAP goal 29)', () => {
  beforeEach(() => resetViteDevWarningForTests());

  it('pins the dev-only end date', () => {
    expect(VITE_DEV_END_DATE).toBe('2027-06-30');
  });

  it('warns once when bundler is vite, naming the end date and the build refusal', () => {
    const first = viteDevWarning('vite');
    expect(first).toContain('2027-06-30');
    expect(first).toContain('dev-only');
    expect(first).toContain('pledge build');
    expect(viteDevWarning('vite')).toBeNull();
  });

  it('stays silent for pledgepack and the default', () => {
    expect(viteDevWarning('pledgepack')).toBeNull();
    expect(viteDevWarning(undefined)).toBeNull();
  });
});
