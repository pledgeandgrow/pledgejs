import type { PledgeRequest, PledgeResponse } from 'pledgestack-shared';

export type ApiMiddleware = (
  req: PledgeRequest,
) => Promise<PledgeResponse | null>;

export function createApiMiddleware(
  handler: ApiMiddleware,
): ApiMiddleware {
  return handler;
}

export function composeMiddleware(
  ...middlewares: ApiMiddleware[]
): ApiMiddleware {
  return async (req: PledgeRequest) => {
    for (const mw of middlewares) {
      const result = await mw(req);
      if (result) return result;
    }
    return null;
  };
}

/**
 * SECURITY-100 E-48: ordering guarantee. `composeMiddleware` trusts
 * declaration order — an auth middleware accidentally placed after a
 * body-reading one lets unauthenticated requests consume (or poison) the
 * body first. `composeOrderedMiddleware` makes phases explicit and refuses
 * an out-of-order chain at composition time rather than at 3am in prod.
 *
 * Phase order is fixed: auth → parse → guard → custom → handler.
 */
export type MiddlewarePhase = 'auth' | 'parse' | 'guard' | 'custom' | 'handler';

const PHASE_ORDER: Record<MiddlewarePhase, number> = {
  auth: 0,
  parse: 1,
  guard: 2,
  custom: 3,
  handler: 4,
};

export interface OrderedMiddleware {
  fn: ApiMiddleware;
  phase: MiddlewarePhase;
  /** Optional name for diagnostics. */
  name?: string;
}

export function composeOrderedMiddleware(entries: OrderedMiddleware[]): ApiMiddleware {
  let lastPhase = -1;
  let handlerSeen = false;
  for (const entry of entries) {
    const order = PHASE_ORDER[entry.phase];
    if (order === undefined) {
      throw new Error(`Unknown middleware phase "${entry.phase}"${entry.name ? ` (${entry.name})` : ''}`);
    }
    if (entry.phase === 'handler' && handlerSeen) {
      throw new Error('Only one handler-phase middleware may terminate the chain');
    }
    if (order < lastPhase) {
      throw new Error(
        `Middleware ordering violation: phase "${entry.phase}"${entry.name ? ` (${entry.name})` : ''} ` +
          'cannot run after a later phase — auth must precede body-reading/handler middleware',
      );
    }
    if (entry.phase === 'handler') handlerSeen = true;
    lastPhase = order;
  }
  return composeMiddleware(...entries.map((e) => e.fn));
}
