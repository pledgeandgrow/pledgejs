import { describe, it, expect, vi, afterEach } from 'vitest';
import { assertProductionBundler } from './build';

describe('assertProductionBundler (1.0 bundler policy)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('allows pledgepack unconditionally', () => {
    expect(() => assertProductionBundler('pledgepack', {})).not.toThrow();
  });

  it('refuses a Vite production build without the escape hatch', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit(${code})`);
    }) as typeof process.exit);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => assertProductionBundler('vite', {})).toThrow('exit(1)');
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('allows a Vite build with PLEDGE_ALLOW_VITE_BUILD=1 (unsupported escape hatch)', () => {
    expect(() =>
      assertProductionBundler('vite', { PLEDGE_ALLOW_VITE_BUILD: '1' }),
    ).not.toThrow();
  });

  it('ignores PLEDGE_ALLOW_VITE_BUILD under security: "strict"', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit(${code})`);
    }) as typeof process.exit);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() =>
      assertProductionBundler('vite', { PLEDGE_ALLOW_VITE_BUILD: '1' }, 'strict'),
    ).toThrow('exit(1)');
    expect(exit).toHaveBeenCalledWith(1);
  });
});
