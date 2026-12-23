import type { PledgeConfig } from 'pledgestack/config';

/**
 * Revocable, encrypted sessions. Read twice: by app/api/session/route.ts,
 * which issues them, and by pledge.config.ts, so that `pledge doctor` can
 * check them. (App code cannot import pledge.config.ts itself: the
 * development server never serves that file.)
 *
 * `store: 'memory'` is per process: switch to 'redis' (or
 * `{ url: process.env.REDIS_URL }` + `npm i ioredis`) for several
 * instances. The signing secret comes from PLEDGE_SESSION_SECRET.
 */
export const session: NonNullable<PledgeConfig['session']> = {
  store: 'memory',
  encrypt: true,
  cookie: { sameSite: 'lax' },
};
