import { describe, it, expect, afterEach } from 'vitest';
import { validateEnv, getPublicEnv, isPublicEnvKey, createEnvGuard } from './env';

const touched: string[] = [];
function setEnv(key: string, value: string) {
  touched.push(key);
  process.env[key] = value;
}
afterEach(() => {
  for (const k of touched.splice(0)) delete process.env[k];
});

describe('validateEnv', () => {
  it('reports missing required keys', () => {
    const r = validateEnv({ DB_URL: { type: 'url', required: true } }, {});
    expect(r.valid).toBe(false);
    expect(r.errors).toEqual([{ key: 'DB_URL', message: 'DB_URL is required but not set' }]);
  });

  it('treats empty string as missing and applies defaults (including public)', () => {
    const r = validateEnv(
      {
        PORT: { type: 'number', required: true, default: 3000, public: true },
        OPT: { type: 'string' },
        SECRET: { type: 'string', default: 'x' },
      },
      { PORT: '' },
    );
    expect(r.valid).toBe(true);
    expect(r.values).toEqual({ PORT: 3000, SECRET: 'x' });
    expect(r.publicValues).toEqual({ PUBLIC_PORT: '3000' });
  });

  it('parses and range-checks numbers', () => {
    const schema = { N: { type: 'number' as const, min: 1, max: 10 } };
    expect(validateEnv(schema, { N: '5' }).values.N).toBe(5);
    expect(validateEnv(schema, { N: 'abc' }).errors[0].message).toBe('N must be a number');
    expect(validateEnv(schema, { N: '0' }).errors[0].message).toBe('N must be at least 1');
    expect(validateEnv(schema, { N: '11' }).errors[0].message).toBe('N must be at most 10');
  });

  it('parses booleans', () => {
    const schema = { B: { type: 'boolean' as const } };
    for (const t of ['true', '1', 'yes']) expect(validateEnv(schema, { B: t }).values.B).toBe(true);
    expect(validateEnv(schema, { B: 'no' }).values.B).toBe(false);
  });

  it('validates URLs', () => {
    const schema = { U: { type: 'url' as const } };
    expect(validateEnv(schema, { U: 'https://example.test' }).valid).toBe(true);
    const bad = validateEnv(schema, { U: 'not a url' });
    expect(bad.valid).toBe(false);
    expect(bad.errors[0].message).toBe('U must be a valid URL');
    expect(bad.values).not.toHaveProperty('U');
  });

  it('validates string length and pattern', () => {
    const schema = { S: { type: 'string' as const, min: 3, max: 5, pattern: '^[a-z]+$' } };
    expect(validateEnv(schema, { S: 'abcd' }).valid).toBe(true);
    expect(validateEnv(schema, { S: 'ab' }).errors.map((e) => e.message)).toEqual(['S must be at least 3 characters']);
    expect(validateEnv(schema, { S: 'abcdef' }).errors.map((e) => e.message)).toEqual(['S must be at most 5 characters']);
    expect(validateEnv(schema, { S: 'AB1' }).errors.map((e) => e.message)).toEqual(['S does not match required pattern']);
    expect(
      validateEnv({ S: { type: 'string', pattern: '[' } }, { S: 'x' }).errors[0].message,
    ).toBe('S has an invalid validation pattern');
  });

  it('only exposes keys marked public', () => {
    const r = validateEnv(
      { API: { type: 'string', public: true }, KEY: { type: 'string' } },
      { API: 'https://api', KEY: 'secret' },
    );
    expect(r.publicValues).toEqual({ PUBLIC_API: 'https://api' });
    expect(JSON.stringify(r.publicValues)).not.toContain('secret');
  });

  it('defaults to process.env', () => {
    setEnv('PLEDGE_ENV_COV_X', 'hello');
    expect(validateEnv({ PLEDGE_ENV_COV_X: { type: 'string' } }).values.PLEDGE_ENV_COV_X).toBe('hello');
  });
});

describe('public env helpers', () => {
  it('getPublicEnv returns only PUBLIC_ keys', () => {
    setEnv('PUBLIC_COV_A', '1');
    setEnv('PRIVATE_COV_B', '2');
    const env = getPublicEnv();
    expect(env.PUBLIC_COV_A).toBe('1');
    expect(env).not.toHaveProperty('PRIVATE_COV_B');
    for (const k of Object.keys(env)) expect(k.startsWith('PUBLIC_')).toBe(true);
  });

  it('isPublicEnvKey', () => {
    expect(isPublicEnvKey('PUBLIC_X')).toBe(true);
    expect(isPublicEnvKey('X_PUBLIC')).toBe(false);
  });
});

describe('createEnvGuard', () => {
  it('throws with all error messages when invalid', () => {
    expect(() =>
      createEnvGuard({ PLEDGE_ENV_COV_MISSING: { type: 'string', required: true } }),
    ).toThrow(/Environment validation failed:\n {2}- PLEDGE_ENV_COV_MISSING: PLEDGE_ENV_COV_MISSING is required/);
  });

  it('returns accessors when valid', () => {
    setEnv('PLEDGE_ENV_COV_N', '42');
    const g = createEnvGuard({
      PLEDGE_ENV_COV_N: { type: 'number', public: true },
    });
    expect(g.get('PLEDGE_ENV_COV_N')).toBe(42);
    expect(g.all).toEqual({ PLEDGE_ENV_COV_N: 42 });
    expect(g.public).toEqual({ PUBLIC_PLEDGE_ENV_COV_N: '42' });
  });
});
