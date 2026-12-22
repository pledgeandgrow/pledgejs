import { stableRpcId, registerUnique } from './rpc-id';
import {
  ACTION_ENDPOINT,
  FORM_ACTION_FIELD,
  csrfHeaders,
  maskCsrfToken,
  FORM_CSRF_FIELD,
  FORM_DECOY_FIELD,
  FORM_REDIRECT_FIELD,
  type ServerActionMeta,
} from 'pledgestack-shared';

/**
 * Server action registry — maps action IDs to their server-side implementations.
 * Populated on the server when serverAction() is called.
 */
const actionRegistry = new Map<string, (...args: unknown[]) => Promise<unknown>>();

const actionIdentities = new Map<string, string>();

/**
 * Creates a type-safe server action.
 *
 * On the server: registers the function and returns a callable reference.
 * On the client: returns a proxy that POSTs to the action endpoint.
 *
 * @example
 * const submitForm = serverAction(async (data: FormData) => {
 *   // runs on server only
 *   return { success: true };
 * });
 *
 * // Can be called from any component — automatically routes to server
 * const result = await submitForm(formData);
 */
export function serverAction<TArgs extends unknown[], TReturn>(
  fn: (...args: TArgs) => Promise<TReturn>,
  options?: {
    name?: string;
    /**
     * Stable id shared by the server and client bundles, conventionally
     * "<file path>#<export name>" (e.g. "todos/actions#addTodo"). Strongly
     * recommended: ids derived from function source can differ between bundles.
     */
    id?: string;
  },
): (...args: TArgs) => Promise<TReturn> {
  const name = options?.name ?? fn.name ?? 'anonymous';
  const actionId = stableRpcId({ prefix: 'action', id: options?.id, name, source: fn.toString() });

  if (typeof window === 'undefined') {
    // Return a function that calls directly on server
    const serverFn = (...args: TArgs): Promise<TReturn> => {
      return fn(...args);
    };

    // Attach metadata for serialization
    (serverFn as unknown as { __pledgeActionId: string; __pledgeActionName: string }).__pledgeActionId = actionId;
    (serverFn as unknown as { __pledgeActionId: string; __pledgeActionName: string }).__pledgeActionName = name;

    // Register the serverFn (which has metadata) instead of the original fn
    registerUnique(actionRegistry, actionId, serverFn as (...args: unknown[]) => Promise<unknown>, fn.toString(), actionIdentities);

    return serverFn;
  }

  // Client-side: return a proxy that POSTs to the action endpoint
  const clientFn = async (...args: TArgs): Promise<TReturn> => {
    // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: ACTION_ENDPOINT is a same-origin framework constant
    const response = await fetch(ACTION_ENDPOINT, {
      method: 'POST',
      // F-53: credentials must never fan out to a cross-origin proxy that
      // shadows the endpoint — the pledge_at cookie is ambient authority.
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...csrfHeaders(),
        'X-Pledge-Action-Id': actionId,
        'X-Pledge-Action-Name': name,
      },
      body: JSON.stringify({ args }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Action failed' }));
      // ROADMAP-2 goal 118: dev responses carry the server-side location and
      // code frame; the dev overlay shows them.
      if (error.devError && typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('pledge:action-error', { detail: { ...error.devError, action: name } }));
      }
      throw new Error(error.message ?? `Server action "${name}" failed`);
    }

    const data = await response.json();
    // redirect() inside the action: the server validated the destination.
    if (data && typeof data.redirect === 'string' && typeof window !== 'undefined') {
      window.location.assign(data.redirect);
      return undefined as TReturn;
    }
    return data.result as TReturn;
  };

  (clientFn as unknown as { __pledgeActionId: string; __pledgeActionName: string }).__pledgeActionId = actionId;
  (clientFn as unknown as { __pledgeActionId: string; __pledgeActionName: string }).__pledgeActionName = name;

  return clientFn;
}

/**
 * Gets a registered server action by ID.
 * Called by the action endpoint handler on the server.
 */
export function getServerAction(actionId: string): ((...args: unknown[]) => Promise<unknown>) | undefined {
  return actionRegistry.get(actionId);
}

/**
 * Gets all registered server actions (for serialization).
 */
export function getAllServerActions(): ServerActionMeta[] {
  const metas: ServerActionMeta[] = [];
  for (const [id, fn] of actionRegistry) {
    metas.push({
      id,
      name: (fn as unknown as { __pledgeActionName?: string })?.__pledgeActionName ?? id,
    });
  }
  return metas;
}

/**
 * ROADMAP goal 63: attributes and hidden fields for a `<form>` that posts to
 * a server action without JavaScript. The endpoint checks the double-submit
 * CSRF token (`csrfToken` must equal the `__pledge_csrf` cookie — issue both
 * with pledgestack-auth `generateCsrfToken()` + `csrfCookie()` or the kit's
 * `issueCsrfToken()`), calls the action with the submitted `FormData`, and
 * answers 303 to `redirectTo` (Post/Redirect/Get).
 *
 * ```tsx
 * const f = actionForm(addTodo, { csrfToken, redirectTo: '/todos' });
 * <form action={f.action} method={f.method}>
 *   {Object.entries(f.fields).map(([n, v]) => <input key={n} type="hidden" name={n} value={v} />)}
 *   <input name="title" /> <button>Add</button>
 *   <div hidden><label>Leave empty <input name={f.decoy} tabIndex={-1} autoComplete="off" /></label></div>
 * </form>
 * ```
 *
 * `decoy` is the tripwire field (`tripwires` in the config): hidden from
 * people, filled by form-spamming bots. A post that fills it is recorded and
 * answered like a success, without running the action.
 */
export function actionForm(
  action: (...args: never[]) => unknown,
  options: { csrfToken: string; redirectTo?: string },
): { action: string; method: 'post'; fields: Record<string, string>; decoy: string } {
  const id = (action as unknown as { __pledgeActionId?: string }).__pledgeActionId;
  if (!id) throw new Error('actionForm: expected a function created with serverAction()');
  if (options.redirectTo !== undefined && (!options.redirectTo.startsWith('/') || options.redirectTo.startsWith('//'))) {
    throw new Error('actionForm: redirectTo must be a same-origin path');
  }
  const fields: Record<string, string> = { [FORM_ACTION_FIELD]: id, [FORM_CSRF_FIELD]: maskCsrfToken(options.csrfToken) };
  if (options.redirectTo) fields[FORM_REDIRECT_FIELD] = options.redirectTo;
  return { action: ACTION_ENDPOINT, method: 'post', fields, decoy: FORM_DECOY_FIELD };
}
