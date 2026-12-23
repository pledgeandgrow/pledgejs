/**
 * Whether the demo is on: sample data, the demo user and test payments.
 * Only when NODE_ENV says `development` (as `pledge dev` does) or `test`. A
 * server that says anything else, or nothing, is treated as the real one.
 */
export function demoMode(): boolean {
  return process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
}
