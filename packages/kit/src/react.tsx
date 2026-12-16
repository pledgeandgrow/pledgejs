/**
 * `@pledgestack/kit/react` — `<Form>`, `<DataTable>`, `<Can>` and
 * `useQuery` (ROADMAP goals 65, 67, 68, 80). Isomorphic: no Node APIs.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type Ref,
  type ReactNode,
} from 'react';
import { CONFIRM_FIELD, CSRF_FIELD, FORM_FETCH_HEADER, GUARD_FIELD, POW_FIELD, SUBMISSION_FIELD } from './constants';
import type { FormGuard } from './form-guard';
import { solvePow } from './pow';
import { formatCell, visibleColumns, type TableColumn, type TableParams, type TableState } from './data-table';
import { Money } from './money';
import { createCan } from './permissions';
import { createQueryClient, hashKey, type OptimisticUpdate, type QueryClient, type QueryKey, type QueryOptions } from './query-cache';
import type { InferSearchParams, SearchParam, SearchParamsDef } from './search-params';
import { uploadFile, type UploadFileOptions, type UploadProgress } from './upload-client';
import { offsetPageInfo, type OffsetPageInfo } from './pagination';
import type { AnySchema, FormFieldDescriptor, ValidationErrors } from './schema';

// ── Permissions (UI hiding only; the server enforces) ──────────────────────

const PermissionsContext = createContext<readonly string[]>([]);

export function PermissionsProvider({ grants, children }: { grants: readonly string[]; children?: ReactNode }) {
  return <PermissionsContext.Provider value={grants}>{children}</PermissionsContext.Provider>;
}

export function useCan(): (permission: string) => boolean {
  return createCan(useContext(PermissionsContext));
}

/** Renders `children` only when the user holds `permission`. Cosmetic — the server re-checks. */
export function Can({ permission, children, fallback = null }: { permission: string; children?: ReactNode; fallback?: ReactNode }) {
  return <>{useCan()(permission) ? children : fallback}</>;
}

// ── Query cache ────────────────────────────────────────────────────────────

const QueryContext = createContext<QueryClient | null>(null);

export function QueryClientProvider({ client, children }: { client: QueryClient; children?: ReactNode }) {
  return <QueryContext.Provider value={client}>{children}</QueryContext.Provider>;
}

let fallbackClient: QueryClient | null = null;
export function useQueryClient(): QueryClient {
  const c = useContext(QueryContext);
  if (c) return c;
  fallbackClient ??= createQueryClient();
  return fallbackClient;
}

export interface UseQueryOptions<T> extends QueryOptions {
  initialData?: T;
  /** Refetch stale data when the window regains focus or the network returns (default true). */
  refetchOnWindowFocus?: boolean;
}

let focusClients: WeakSet<QueryClient> | null = null;
/** One focus/online/visibility listener per client (goal 127). */
function watchFocus(client: QueryClient): void {
  if (typeof window === 'undefined') return;
  focusClients ??= new WeakSet();
  if (focusClients.has(client)) return;
  focusClients.add(client);
  const onFocus = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    client.focus();
  };
  window.addEventListener('focus', onFocus);
  window.addEventListener('online', onFocus);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onFocus);
}

/**
 * Cached, de-duplicated data for a key. Stale data stays on screen while a
 * refetch runs (stale-while-revalidate); invalidation, a tag named by an
 * action's `revalidate`, or regaining window focus after `staleTime` all
 * refetch.
 */
export function useQuery<T>(key: QueryKey, fn: () => Promise<T>, opts?: UseQueryOptions<T>) {
  const client = useQueryClient();
  const h = hashKey(key);
  const [error, setError] = useState<unknown>(undefined);
  const [version, setVersion] = useState(0);
  if (opts?.initialData !== undefined && client.getQueryData(key) === undefined) client.setQueryData(key, opts.initialData, opts);
  const subscribe = useCallback(
    (cb: () => void) => client.subscribe(key, () => { setVersion((v) => v + 1); cb(); }),
    // The hashed key is the identity (deps are intentionally h, not key).
    [client, h],
  );
  const data = useSyncExternalStore(subscribe, () => client.getQueryData<T>(key), () => client.getQueryData<T>(key));
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (opts?.refetchOnWindowFocus !== false) watchFocus(client);
  }, [client]);
  useEffect(() => {
    if (client.isStale(key, opts)) {
      client.fetchQuery(key, () => fnRef.current(), opts).then(() => setError(undefined), setError);
    }
    // Refetch on key change, invalidation or focus.
  }, [client, h, version]);
  return {
    data,
    error,
    isLoading: data === undefined && error === undefined,
    isFetching: client.isFetching(key),
  };
}

/** A route loader with a cache key and tags (ROADMAP-2 goal 127). */
export interface Loader<A, T> {
  readonly name: string;
  key(args: A): QueryKey;
  readonly options: QueryOptions;
  load(args: A): Promise<T>;
  /** Fetches through a client (server prefetch, or imperative client use). */
  fetch(client: QueryClient, args: A): Promise<T>;
}

/**
 * Defines route data once for the server render and the client cache:
 * `defineLoader('orders', ({ page }) => api.orders(page), { tags: ['orders'], staleTime: 30_000 })`.
 */
export function defineLoader<A, T>(name: string, load: (args: A) => Promise<T>, options: QueryOptions = {}): Loader<A, T> {
  const loader: Loader<A, T> = {
    name,
    key: (args) => [name, args as unknown],
    options: { ...options, tags: [name, ...(options.tags ?? [])] },
    load,
    fetch: (client, args) => client.fetchQuery(loader.key(args), () => load(args), loader.options),
  };
  return loader;
}

/** `useQuery` for a loader; `initialData` is what the server rendered with. */
export function useLoader<A, T>(loader: Loader<A, T>, args: A, opts?: Omit<UseQueryOptions<T>, 'tags' | 'staleTime'>) {
  return useQuery(loader.key(args), () => loader.load(args), { ...loader.options, ...opts });
}

/**
 * Runs a mutation with optimistic cache edits (ROADMAP-2 goal 129): the
 * edits show at once and are rolled back if the server call throws or
 * answers `{ ok: false }`; on success the action's `revalidate` tags refetch.
 */
export function useOptimisticMutation<V, R>(
  mutation: (vars: V) => Promise<R>,
  updates: (vars: V) => readonly OptimisticUpdate<any>[],
) {
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const run = useCallback(
    async (vars: V): Promise<R | undefined> => {
      setPending(true);
      setError(undefined);
      try {
        const r = await client.mutate(updates(vars), () => mutation(vars));
        const failed = r && typeof r === 'object' && (r as { ok?: boolean }).ok === false;
        if (failed) setError((r as { error?: unknown }).error ?? 'failed');
        return r;
      } catch (err) {
        setError(err);
        return undefined;
      } finally {
        setPending(false);
      }
    },
    [client, mutation, updates],
  );
  return { mutate: run, pending, error };
}

// ── Uploads: drag and drop, progress, resume (ROADMAP-2 goal 134) ─────────

export interface DropZoneProps {
  onFiles: (files: File[]) => void;
  /** `accept` for the file input (e.g. `image/*`). */
  accept?: string;
  multiple?: boolean;
  label?: ReactNode;
  className?: string;
}

/**
 * A drop target that is also a labelled file input, so it works with the
 * keyboard, screen readers and without drag and drop.
 */
export function DropZone(p: DropZoneProps) {
  const id = useId();
  const [over, setOver] = useState(false);
  return (
    <div
      className={p.className}
      data-pledge-dropzone=""
      data-dragover={over || undefined}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (files.length) p.onFiles(p.multiple ? files : files.slice(0, 1));
      }}
    >
      <label htmlFor={id}>{p.label ?? 'Drop a file here or choose one'}</label>
      <input
        id={id}
        type="file"
        accept={p.accept}
        multiple={p.multiple}
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          if (files.length) p.onFiles(files);
          e.currentTarget.value = '';
        }}
      />
    </div>
  );
}

/** Upload state for one file: progress, result, error, and `resume()` after a failure. */
export function useUpload<T = { key: string; contentType: string; size: number }>(options: Omit<UploadFileOptions, 'onProgress' | 'signal'> = {}) {
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [result, setResult] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const last = useRef<File | null>(null);
  const abort = useRef<AbortController | null>(null);
  const opts = useRef(options);
  opts.current = options;
  const start = useCallback(async (file: File): Promise<T | null> => {
    last.current = file;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setPending(true);
    setError(null);
    setResult(null);
    try {
      const r = await uploadFile<T>(file, { ...opts.current, signal: ctrl.signal, onProgress: setProgress });
      setResult(r);
      return r;
    } catch (err) {
      setError(err);
      return null;
    } finally {
      setPending(false);
    }
  }, []);
  const resume = useCallback(() => (last.current ? start(last.current) : Promise.resolve(null)), [start]);
  const cancel = useCallback(() => abort.current?.abort(), []);
  const percent = progress && progress.total ? Math.floor((progress.sent / progress.total) * 100) : 0;
  return { upload: start, resume, cancel, progress, percent, result, error, pending };
}

// ── Nested and array fields (ROADMAP-2 goal 133) ──────────────────────────

/** Form name for a nested value: `fieldName('items', 2, 'quantity')` → `items.2.quantity`. */
export function fieldName(...path: Array<string | number>): string {
  return path.join('.');
}

let fieldArrayKey = 0;

/**
 * Rows of an array field (line items, addresses) with stable React keys:
 * `append`, `remove` and `move` re-number the inputs' names, so a post
 * always carries `items.0…n-1` in display order. The server validates the
 * whole list with the schema (`f.array(f.object({...}))`) and returns errors
 * per path (`items.1.quantity`).
 */
export function useFieldArray<T>(initial: readonly T[] = []) {
  const [rows, setRows] = useState(() => initial.map((value) => ({ key: `fa${++fieldArrayKey}`, value })));
  const append = useCallback((value: T) => setRows((r) => [...r, { key: `fa${++fieldArrayKey}`, value }]), []);
  const remove = useCallback((index: number) => setRows((r) => r.filter((_, i) => i !== index)), []);
  const move = useCallback((from: number, to: number) => setRows((r) => {
    const next = [...r];
    const [row] = next.splice(from, 1);
    if (row) next.splice(Math.max(0, Math.min(to, next.length)), 0, row);
    return next;
  }), []);
  const update = useCallback((index: number, value: T) => setRows((r) => r.map((row, i) => (i === index ? { ...row, value } : row))), []);
  return { rows, append, remove, move, update };
}

/** The error for a nested path, from `ParseResult.errors` / `<Form errors>`. */
export function errorAt(errors: ValidationErrors | undefined, ...path: Array<string | number>): string | undefined {
  return errors?.[fieldName(...path)];
}

// ── Virtualized lists and tables (ROADMAP-2 goal 132) ─────────────────────

/** The rows to render for a scroll position (fixed row height). */
export function virtualWindow(opts: { count: number; rowHeight: number; viewportHeight: number; scrollTop: number; overscan?: number }) {
  const { count, rowHeight, viewportHeight } = opts;
  const overscan = opts.overscan ?? 8;
  const maxTop = Math.max(0, count * rowHeight - viewportHeight);
  const top = Math.min(Math.max(0, opts.scrollTop), maxTop);
  const first = Math.floor(top / rowHeight);
  const visible = Math.ceil(viewportHeight / rowHeight) + 1;
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, first + visible + overscan);
  return { start, end, offsetTop: start * rowHeight, totalHeight: count * rowHeight };
}

export interface VirtualListProps<T> {
  items: readonly T[];
  /** Fixed row height in px. */
  rowHeight: number;
  /** Viewport height in px. */
  height: number;
  overscan?: number;
  renderRow: (item: T, index: number) => ReactNode;
  getKey?: (item: T, index: number) => string | number;
  /** Accessible name of the list. */
  label?: string;
  className?: string;
}

/**
 * Renders only the rows in view (plus `overscan`) of a large client-side
 * dataset: a 50k-row list mounts a few dozen DOM rows, and scrolling
 * re-renders that window only.
 */
export function VirtualList<T>(p: VirtualListProps<T>) {
  const [scrollTop, setScrollTop] = useState(0);
  const w = virtualWindow({ count: p.items.length, rowHeight: p.rowHeight, viewportHeight: p.height, scrollTop, overscan: p.overscan });
  const rows: ReactNode[] = [];
  for (let i = w.start; i < w.end; i++) {
    rows.push(
      <div
        key={p.getKey ? p.getKey(p.items[i], i) : i}
        role="listitem"
        aria-setsize={p.items.length}
        aria-posinset={i + 1}
        style={{ position: 'absolute', top: i * p.rowHeight, left: 0, right: 0, height: p.rowHeight }}
      >
        {p.renderRow(p.items[i], i)}
      </div>,
    );
  }
  return (
    <div
      role="list"
      aria-label={p.label}
      className={p.className}
      tabIndex={0}
      data-pledge-virtual=""
      style={{ height: p.height, overflowY: 'auto', position: 'relative' }}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
    >
      <div style={{ height: w.totalHeight, position: 'relative' }}>{rows}</div>
    </div>
  );
}

// ── Typed search params (ROADMAP-2 goal 126) ───────────────────────────────

const SEARCH_EVENT = 'pledge:search-params';

function subscribeSearch(cb: () => void): () => void {
  window.addEventListener('popstate', cb);
  window.addEventListener(SEARCH_EVENT, cb);
  return () => {
    window.removeEventListener('popstate', cb);
    window.removeEventListener(SEARCH_EVENT, cb);
  };
}

/**
 * The page's search params, parsed with the same definition the server
 * loader uses (`defineSearchParams`). Invalid values read as their default.
 * The setter merges a patch, writes a canonical URL (defaults omitted) with
 * `history.pushState` (or `replace`), and re-renders every user of the hook.
 * On the server, pass `initial` (the loader's parsed values).
 */
export function useSearchParams<S extends Record<string, SearchParam<unknown>>>(
  def: SearchParamsDef<S>,
  initial?: InferSearchParams<S>,
): [InferSearchParams<S>, (patch: Partial<InferSearchParams<S>>, opts?: { replace?: boolean }) => void] {
  const search = useSyncExternalStore(
    subscribeSearch,
    () => window.location.search,
    () => (initial ? `?${def.serialize(initial)}` : ''),
  );
  const values = def.parse(search);
  const set = useCallback(
    (patch: Partial<InferSearchParams<S>>, opts?: { replace?: boolean }) => {
      const next = def.merge(def.parse(window.location.search), patch);
      const href = def.href(window.location.pathname, next) + window.location.hash;
      if (opts?.replace) window.history.replaceState(window.history.state, '', href);
      else window.history.pushState(window.history.state, '', href);
      window.dispatchEvent(new Event(SEARCH_EVENT));
    },
    [def],
  );
  return [values, set];
}

// ── Form ───────────────────────────────────────────────────────────────────

function nonce(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Solves the guard's puzzle and waits out its minimum fill time, counted from
 * when the form mounted (after the server issued the guard), so a fast
 * person, such as one using a password manager, is never refused as a bot.
 */
async function readyGuard(guard: FormGuard, mountedAt: number, signal?: AbortSignal): Promise<string | undefined> {
  const nonce = guard.difficulty > 0 ? await solvePow(guard.challenge, guard.difficulty, { signal }) : undefined;
  const wait = guard.minFillMs + 100 - (Date.now() - mountedAt);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  return nonce;
}

/** The guard's hidden fields: the signed token, the honeypot and the proof-of-work answer. */
function GuardInputs({ guard, powRef }: { guard: FormGuard; powRef?: Ref<HTMLInputElement> }) {
  return (
    <>
      <input type="hidden" name={GUARD_FIELD} value={guard.token} suppressHydrationWarning readOnly />
      {powRef && <input type="hidden" name={POW_FIELD} defaultValue="" ref={powRef} />}
      {/* Honeypot: hidden from people and assistive tech, left empty by them; bots fill it. */}
      <div hidden aria-hidden="true">
        <label>
          Leave this field empty
          <input type="text" name={guard.honeypot} defaultValue="" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      {guard.difficulty > 0 && !guard.noScript && (
        <noscript>
          <p role="alert">This form needs JavaScript to check that you are not a bot. Turn JavaScript on and reload the page.</p>
        </noscript>
      )}
    </>
  );
}

/**
 * A guard for a plain HTML `<form>` (one that posts without `<Form>`, such as
 * a sign-in page). Put it inside the form, in an island or sprout so it runs
 * in the browser: on submit it solves the proof-of-work puzzle, fills in the
 * answer and submits the form again. Server-rendered without JavaScript, it
 * still renders the token and the honeypot.
 */
export function GuardFields({ guard }: { guard: FormGuard }) {
  const pow = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const form = pow.current?.form;
    if (!form) return;
    const mountedAt = Date.now();
    const controller = new AbortController();
    let state: 'idle' | 'solving' | 'ready' = 'idle';
    const onSubmit = (e: SubmitEvent) => {
      if (state === 'ready') return;
      e.preventDefault();
      if (state === 'solving') return;
      state = 'solving';
      const submitter = e.submitter;
      readyGuard(guard, mountedAt, controller.signal).then(
        (nonce) => {
          if (pow.current && nonce) pow.current.value = nonce;
          state = 'ready';
          form.requestSubmit(submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement ? submitter : undefined);
        },
        () => { state = 'idle'; },
      );
    };
    form.addEventListener('submit', onSubmit);
    return () => {
      controller.abort();
      form.removeEventListener('submit', onSubmit);
    };
  }, [guard]);
  return <GuardInputs guard={guard} powRef={pow} />;
}

/** Hidden fields the framework adds to a form; never user values. */
const FRAMEWORK_FORM_FIELDS = new Set([CSRF_FIELD, SUBMISSION_FIELD, GUARD_FIELD, POW_FIELD]);

export interface FormProps {
  /** POST target — the plain HTML form posts here when JS is off. */
  action: string;
  schema?: AnySchema;
  /** Explicit fields (defaults to `schema.formFields()`). */
  fields?: FormFieldDescriptor[];
  /** CSRF token issued with the page (`issueCsrfToken()`); rendered as a hidden field. */
  csrfToken: string;
  /** One-time submission token (`myAction.issueToken()`) for actions declared with `replay` (goal 156). */
  submissionToken?: string;
  /**
   * Hardened form: the guard from `await myAction.issueGuard({ csrfToken, userId, ip })`
   * for actions declared with `protect`. Renders the signed form token and a
   * honeypot, and solves the proof-of-work puzzle before an enhanced submit.
   */
  guard?: FormGuard;
  /** Server validation errors from a previous (no-JS) post. */
  errors?: ValidationErrors;
  /** Values to re-fill after a failed post, or to edit an existing record. */
  values?: Record<string, unknown>;
  submitLabel?: string;
  /** Enhanced submissions: called with the action's JSON result on success. */
  onSuccess?: (result: { ok: true; data: unknown; revalidate: string[] }) => void;
  /** Navigate here after an enhanced success (same-origin path). */
  redirectTo?: string;
  /**
   * Optimistic cache edits for an enhanced submission (ROADMAP-2 goal 129),
   * from the submitted values. Rolled back if the action fails or the
   * network does; needs a `QueryClientProvider`.
   */
  optimistic?: (values: Record<string, string>) => readonly OptimisticUpdate<any>[];
  children?: ReactNode;
  className?: string;
}

function valueOf(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (v instanceof Money) return v.toDecimal();
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v);
}

function FieldInput({ field, id, value, error }: { field: FormFieldDescriptor; id: string; value: string | undefined; error?: string }) {
  const describedBy = error ? `${id}-error` : undefined;
  const common = {
    id,
    name: field.name,
    required: field.required,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
    autoComplete: field.pii ? 'off' : undefined,
  } as const;
  switch (field.input) {
    case 'textarea':
      return <textarea {...common} defaultValue={value} minLength={field.minLength} maxLength={field.maxLength} />;
    case 'checkbox':
      return <input {...common} type="checkbox" required={false} defaultChecked={value === 'true' || value === 'on'} />;
    case 'select':
      return (
        <select {...common} defaultValue={value ?? (field.required ? undefined : '')}>
          {!field.required && <option value="">—</option>}
          {field.options?.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    default:
      return (
        <input
          {...common}
          type={field.input}
          defaultValue={value}
          min={field.min}
          max={field.max}
          step={field.step}
          minLength={field.minLength}
          maxLength={field.maxLength}
          inputMode={field.inputMode}
          pattern={field.currency ? '-?\\d+(\\.\\d+)?' : undefined}
        />
      );
  }
}

/**
 * A schema-driven form that works without JavaScript (plain POST with a
 * hidden CSRF field and a submission nonce) and, once hydrated, submits
 * with fetch: pending state, a double-submit guard and server errors shown
 * inline without a reload.
 */
export function Form(props: FormProps) {
  const fields = props.fields ?? props.schema?.formFields() ?? [];
  const baseId = useId();
  const [errors, setErrors] = useState<ValidationErrors>(props.errors ?? {});
  const [pending, setPending] = useState(false);
  const [submission, setSubmission] = useState(() => props.submissionToken ?? nonce());
  const [guard, setGuard] = useState<FormGuard | undefined>(props.guard);
  const guardMountedAt = useRef(0);
  useEffect(() => { guardMountedAt.current = Date.now(); }, [guard]);
  const inFlight = useRef(false);
  const queryClient = useContext(QueryContext);

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Double-submit guard: a second click while the first request is in
    // flight does nothing (the server guard covers the no-JS case).
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try {
      if (!props.action.startsWith('/') || props.action.startsWith('//')) throw new Error('Form action must be a same-origin path');
      const body = new FormData(e.currentTarget);
      // A guarded form solves its puzzle just before sending (a few hundred ms at the default difficulty).
      if (guard) {
        const nonce = await readyGuard(guard, guardMountedAt.current);
        if (nonce) body.set(POW_FIELD, nonce);
      }
      type Result =
        | { ok: true; data: unknown; revalidate: string[]; nextToken?: string; nextGuard?: FormGuard }
        | { ok: false; error: string; errors?: ValidationErrors; nextToken?: string; nextGuard?: FormGuard };
      const submit = async (): Promise<Result> => {
        // eslint-disable-next-line pledge/no-unsafe-fetch -- browser-side POST to a same-origin path checked above
        const res = await fetch(props.action, {
          method: 'POST',
          body,
          credentials: 'same-origin',
          headers: { [FORM_FETCH_HEADER]: '1', accept: 'application/json' },
        });
        return (await res.json()) as Result;
      };
      const optimistic = queryClient && props.optimistic;
      const result = optimistic
        ? await queryClient.mutate(props.optimistic!(Object.fromEntries([...body.entries()].filter((kv): kv is [string, string] => typeof kv[1] === 'string' && !FRAMEWORK_FORM_FIELDS.has(kv[0]) && kv[0] !== guard?.honeypot))), submit)
        : await submit();
      if (result.nextToken) setSubmission(result.nextToken);
      if (result.nextGuard) setGuard(result.nextGuard);
      if (result.ok) {
        setErrors({});
        if (!result.nextToken) setSubmission(nonce());
        if (!optimistic) queryClient?.applyActionResult(result);
        props.onSuccess?.(result);
        if (props.redirectTo?.startsWith('/') && !props.redirectTo.startsWith('//')) window.location.assign(props.redirectTo);
      } else {
        setErrors(result.errors ?? { _: result.error });
      }
    } catch {
      setErrors({ _: 'Network error — please try again.' });
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  const formError = errors._;
  return (
    <form method="post" action={props.action} onSubmit={onSubmit} aria-busy={pending || undefined} className={props.className}>
      <input type="hidden" name={CSRF_FIELD} value={props.csrfToken} />
      <input type="hidden" name={SUBMISSION_FIELD} value={submission} suppressHydrationWarning readOnly />
      {guard && <GuardInputs guard={guard} />}
      {formError && <p role="alert" id={`${baseId}-form-error`}>{formError}</p>}
      {fields.map((field) => {
        const id = `${baseId}-${field.name}`;
        const error = errors[field.name];
        return (
          <div key={field.name} data-field={field.name}>
            <label htmlFor={id}>
              {field.label}
              {field.currency ? ` (${field.currency})` : ''}
            </label>
            <FieldInput field={field} id={id} value={valueOf(props.values?.[field.name]) ?? field.defaultValue} error={error} />
            {error && <p role="alert" id={`${id}-error`}>{error}</p>}
          </div>
        );
      })}
      {props.children}
      <button type="submit" disabled={pending} aria-disabled={pending || undefined}>
        {pending ? 'Saving…' : props.submitLabel ?? 'Save'}
      </button>
    </form>
  );
}

// ── ConfirmAction (ROADMAP-2 goal 157) ─────────────────────────────────────

/** How long the confirm button stays inert after it becomes enabled (defeats double-click hijacking). */
export const CONFIRM_ARM_DELAY_MS = 500;

export interface ConfirmActionProps {
  /** POST target of an `action({ confirm })`. */
  action: string;
  csrfToken: string;
  submissionToken?: string;
  /** The phrase the user must type; must equal the action's `confirm`. */
  phrase: string;
  /** Button label, e.g. "Delete workspace". */
  label: string;
  /** What will happen, shown above the field. */
  children?: ReactNode;
  /** Server error from a previous (no-JS) post. */
  error?: string;
  className?: string;
}

/**
 * A destructive-action confirmation that resists UI redress:
 * - the user types `phrase` (the server checks it too, so a no-JS or forged
 *   post cannot skip it);
 * - when the page is framed the button stays disabled and says why (the
 *   server also refuses framed submissions, and `frame-ancestors 'none'`
 *   keeps other sites from framing the page at all);
 * - the button arms only `CONFIRM_ARM_DELAY_MS` after the phrase matches, so
 *   a click aimed at something that was under the pointer before cannot
 *   land on it.
 */
export function ConfirmAction(props: ConfirmActionProps) {
  const id = useId();
  const [typed, setTyped] = useState('');
  const [framed, setFramed] = useState(false);
  const [armed, setArmed] = useState(false);
  // Without JS the button works and the server checks the phrase and the frame.
  const [hydrated, setHydrated] = useState(false);
  const matches = typed.trim() === props.phrase;

  useEffect(() => {
    setHydrated(true);
    try {
      setFramed(window.top !== window.self);
    } catch {
      // Cross-origin parent: reading window.top throws, which means framed.
      setFramed(true);
    }
  }, []);

  useEffect(() => {
    setArmed(false);
    if (!matches) return;
    const t = setTimeout(() => setArmed(true), CONFIRM_ARM_DELAY_MS);
    return () => clearTimeout(t);
  }, [matches]);

  const disabled = hydrated && (framed || !matches || !armed);
  return (
    <form method="post" action={props.action} className={props.className} data-confirm-action="">
      <input type="hidden" name={CSRF_FIELD} value={props.csrfToken} />
      <input type="hidden" name={SUBMISSION_FIELD} value={props.submissionToken ?? nonce()} suppressHydrationWarning readOnly />
      {props.children}
      {framed && <p role="alert">This action is disabled because the page is shown inside another page.</p>}
      {props.error && <p role="alert">{props.error}</p>}
      <label htmlFor={id}>
        Type <strong>{props.phrase}</strong> to confirm
      </label>
      <input id={id} name={CONFIRM_FIELD} autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} required />
      <button type="submit" disabled={disabled} aria-disabled={disabled || undefined}>
        {props.label}
      </button>
    </form>
  );
}

// ── DataTable ──────────────────────────────────────────────────────────────

export interface DataTableColumn<R> extends TableColumn {
  render?: (row: R) => ReactNode;
}

export interface DataTableProps<R extends Record<string, unknown>> {
  columns: DataTableColumn<R>[];
  rows: R[];
  total: number;
  /** From `loadTable()`; when given, the pager uses it (goal 138). */
  pageInfo?: OffsetPageInfo;
  state: TableState;
  params: TableParams;
  /** Page path the table lives on (links are built from it). */
  basePath: string;
  rowKey?: keyof R & string;
  caption?: string;
  /** Show the CSV export link (default true). */
  exportable?: boolean;
  /** Where the CSV export link points (default `basePath`) — e.g. an API route that returns `csvResponse`. */
  exportPath?: string;
  /** Show the search box (default true). */
  searchable?: boolean;
  /** Let users pick visible columns (kept in the URL as `cols`, goal 131; default true). */
  columnPicker?: boolean;
}

/**
 * Server-rendered table whose sort, page, search and export are links and a
 * GET form — all state lives in the URL, so it works without JS and every
 * view is shareable.
 */
export function DataTable<R extends Record<string, unknown>>(p: DataTableProps<R>) {
  const { state, params, basePath } = p;
  const info = p.pageInfo ?? offsetPageInfo(state.page, state.pageSize, p.total);
  const pages = info.pageCount;
  const href = (patch: Partial<TableState>) => params.href(basePath, { ...state, ...patch });
  const columns = visibleColumns(p.columns, state);
  const keep = (omit: string[]) =>
    [...new URLSearchParams(params.serialize({ ...state, page: 1 }))].filter(([k]) => !omit.includes(k));
  return (
    <div data-pledge-datatable="">
      {p.columnPicker !== false && (
        <details>
          <summary>Columns</summary>
          <form method="get" action={basePath}>
            {keep(['cols']).map(([k, v], i) => <input key={`${k}${i}`} type="hidden" name={k} value={v} />)}
            {p.columns.map((c) => (
              <label key={c.key}>
                <input type="checkbox" name="cols" value={c.key} defaultChecked={columns.includes(c)} /> {c.label}
              </label>
            ))}
            <button type="submit">Apply</button>
          </form>
        </details>
      )}
      {p.searchable !== false && (
        <form method="get" action={basePath} role="search">
          <input type="search" name="q" defaultValue={state.q} aria-label="Search" />
          {state.sort !== params.spec.sort.fallback && <input type="hidden" name="sort" value={state.sort} />}
          {state.dir !== 'asc' && <input type="hidden" name="dir" value={state.dir} />}
          <button type="submit">Search</button>
        </form>
      )}
      <table>
        {p.caption && <caption>{p.caption}</caption>}
        <thead>
          <tr>
            {columns.map((c) => {
              const active = state.sort === c.key;
              return (
                <th key={c.key} scope="col" aria-sort={active ? (state.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {c.sortable ? (
                    <a href={href({ sort: c.key, dir: active && state.dir === 'asc' ? 'desc' : 'asc', page: 1 })}>{c.label}</a>
                  ) : (
                    c.label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {p.rows.length === 0 ? (
            <tr><td colSpan={columns.length}>No results</td></tr>
          ) : (
            p.rows.map((row, i) => (
              <tr key={p.rowKey ? String(row[p.rowKey]) : i}>
                {columns.map((c) => (
                  <td key={c.key}>{c.render ? c.render(row) : row[c.key] instanceof Money ? (row[c.key] as Money).format() : formatCell(row[c.key])}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
      <nav aria-label="Pagination">
        {info.hasPrev ? <a rel="prev" href={href({ page: info.page - 1 })}>Previous</a> : <span aria-disabled="true">Previous</span>}
        <span>Page {Math.min(info.page, pages)} of {pages} ({info.total} total)</span>
        {info.hasNext ? <a rel="next" href={href({ page: info.page + 1 })}>Next</a> : <span aria-disabled="true">Next</span>}
      </nav>
      {p.exportable !== false && <a href={params.href(p.exportPath ?? basePath, { ...state, format: 'csv', page: 1 })} download>Export CSV</a>}
      {p.exportable !== false && <a href={params.href(p.exportPath ?? basePath, { ...state, format: 'xlsx', page: 1 })} download>Export XLSX</a>}
    </div>
  );
}

// ROADMAP-2 goals 169, 171: server-rendered, no-JS notification bell and jobs dashboard.
export { NotificationBell, type NotificationBellProps } from './notification-bell';
export { JobsDashboard, type JobsDashboardProps } from './jobs-table';
