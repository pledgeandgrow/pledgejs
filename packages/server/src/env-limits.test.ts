import { afterEach, describe, expect, it, vi } from 'vitest';
import { envLimit, maxBodySize, requestTimeoutMs } from './env-limits';

afterEach(() => vi.restoreAllMocks());

describe('env limits fail closed', () => {
  it('uses the default when unset or empty', () => {
    expect(maxBodySize({})).toBe(1_048_576);
    expect(requestTimeoutMs({ PLEDGE_REQUEST_TIMEOUT: '' })).toBe(30_000);
  });

  it('accepts a plain positive integer', () => {
    expect(maxBodySize({ PLEDGE_MAX_BODY_SIZE: '2048' })).toBe(2048);
    expect(requestTimeoutMs({ PLEDGE_REQUEST_TIMEOUT: ' 5000 ' })).toBe(5000);
  });

  it('never weakens a limit on a malformed value (parseInt("1mb") is NaN, and size > NaN is always false)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const raw of ['1mb', 'abc', '-1', '0', '1e9', '12.5', 'Infinity', '99999999999999999999']) {
      expect(envLimit(`TEST_LIMIT_${raw}`, 100, { [`TEST_LIMIT_${raw}`]: raw })).toBe(100);
    }
    expect(warn).toHaveBeenCalled();
  });
});
