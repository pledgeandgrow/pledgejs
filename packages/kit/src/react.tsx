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
  type ReactNode,
} from 'react';
import { CONFIRM_FIELD, CSRF_FIELD, FORM_FETCH_HEADER, SUBMISSION_FIELD } from './constants';
import { maskCsrfToken } from 'pledgestack-shared';
import {
  BULK_FIELD, columnWidths, DEFAULT_PINNED_WIDTH, MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH, formatCellAs, groupRows, orderPinned, SELECT_FIELD, visibleColumns,
  type TableColumn, type TableParams, type TableState,
} from './data-table';
import { enhanceDataTable } from './data-table-enhance';
import { Money } from './money';
import { createCan } from './permissions';
import { createQueryClient, hashKey, type OptimisticUpdate, type QueryClient, type QueryKey, type QueryOptions } from './query-cache';
import { loadServerQuery, seedServerQuery, serverQueryKey, type QueryRef, type QueryResult } from './query-client';
import { connectLiveQueries, type ConnectLiveOptions } from './live-queries';
import type { RealtimeConnection } from './realtime';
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

export { queryRef, fetchServerQuery, seedServerQuery, serverQueryKey, ServerQueryError, type QueryRef, type QueryResult } from './query-client';

export interface UseServerQueryOptions<T> {
  /** What the server rendered with (`await query.run(input, ctx)`): no fetch on mount while it is fresh. */
  initial?: QueryResult<T>;
  /** Refetch stale data when the window regains focus or the network returns (default true). */
  refetchOnWindowFocus?: boolean;
}

/**
 * Data from a `defineQuery` on the server. No key and no invalidation list:
 * the server reports which tables and rows it read, and any action that
 * writes one of them refetches this query.
 */
export function useServerQuery<A, T>(ref: QueryRef<A, T>, args: A, opts: UseServerQueryOptions<T> = {}) {
  const client = useQueryClient();
  const key = serverQueryKey(ref, args);
  const initial = opts.initial;
  if (initial?.ok && client.getQueryData(key) === undefined) seedServerQuery(client, ref, args, initial);
  const staleTime = ref.staleTime ?? (initial?.ok ? initial.staleTime : undefined);
  return useQuery<T>(key, () => loadServerQuery(client, ref, args), { staleTime, refetchOnWindowFocus: opts.refetchOnWindowFocus });
}

/**
 * Keeps the cache live for as long as the component is mounted: writes by
 * other users of the tenant refetch the queries on screen. `conn` is a
 * `connectRealtime('/ws/live')` connection; keep it stable between renders.
 */
export function useLiveQueries(conn: Pick<RealtimeConnection, 'subscribe'> | null | undefined, options: ConnectLiveOptions = {}): void {
  const client = useQueryClient();
  const tables = options.tables?.join(',');
  useEffect(() => {
    if (!conn) return;
    return connectLiveQueries(client, conn, options);
    // `tables` is compared by content.
  }, [client, conn, tables]);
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
  /**
   * Check the rendered fields against `schema` in the browser before
   * sending (default true when `schema` is given). The server validates
   * again whatever this says.
   */
  validate?: boolean;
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
      if (props.schema && props.validate !== false) {
        const checked = props.schema.parseForm(body);
        if (!checked.ok) {
          // Only fields on screen: one left out for this viewer is the server's to judge.
          const shown = new Set(fields.map((f) => f.name));
          const mine = Object.fromEntries(Object.entries(checked.errors).filter(([k]) => shown.has(k.split(/[.[]/)[0])));
          if (Object.keys(mine).length) {
            setErrors(mine);
            return;
          }
        }
      }
      type Result =
        | { ok: true; data: unknown; revalidate: string[]; nextToken?: string }
        | { ok: false; error: string; errors?: ValidationErrors; nextToken?: string };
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
        ? await queryClient.mutate(props.optimistic!(Object.fromEntries([...body.entries()].filter((kv): kv is [string, string] => typeof kv[1] === 'string' && kv[0] !== CSRF_FIELD && kv[0] !== SUBMISSION_FIELD))), submit)
        : await submit();
      if (result.nextToken) setSubmission(result.nextToken);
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
      <input type="hidden" name={CSRF_FIELD} value={maskCsrfToken(props.csrfToken)} />
      <input type="hidden" name={SUBMISSION_FIELD} value={submission} suppressHydrationWarning readOnly />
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
      <input type="hidden" name={CSRF_FIELD} value={maskCsrfToken(props.csrfToken)} />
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

export interface DataTableSelection {
  /** POST target for the bulk actions (same-origin path); read it with `readSelection()`. */
  action: string;
  /** CSRF token issued with the page (`issueCsrfToken()`). */
  csrfToken: string;
  /** One submit button each; `value` is what `readSelection()` returns as `action`. */
  actions: ReadonlyArray<{ value: string; label: string }>;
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
  /** Custom cells by column key, for columns that came from the schema (`defineTable`). */
  cells?: Partial<Record<string, (row: R) => ReactNode>>;
  caption?: string;
  /** Show the CSV export link (default true). */
  exportable?: boolean;
  /** Where the CSV export link points (default `basePath`) — e.g. an API route that returns `csvResponse`. */
  exportPath?: string;
  /** Show the search box (default true). */
  searchable?: boolean;
  /** Let users pick visible columns (kept in the URL as `cols`, goal 131; default true). */
  columnPicker?: boolean;
  /** Let users pin columns to the left edge (URL `pin`; default true, in the Columns panel). */
  pinnable?: boolean;
  /** Let users group rows by a column (URL `group`; default true, in the Columns panel). */
  groupable?: boolean;
  /** From `loadTable()` when grouped: rows per group across all pages. */
  groupCounts?: Record<string, number>;
  /**
   * Render a resize handle on every column (URL `w`). Dragging needs
   * `<InteractiveDataTable>` or `enhanceDataTable()`; widths already in the
   * URL apply without JavaScript.
   */
  resizable?: boolean;
  /** Row checkboxes and bulk-action buttons, posted as a plain form. Needs `rowKey`. */
  selection?: DataTableSelection;
}

const SELECT_COLUMN_WIDTH = 40;
const PINNED_BG = 'var(--pledge-table-pinned-bg, Canvas)';

/**
 * Server-rendered table whose sort, page, search, grouping, pinning, column
 * widths and export are links and GET forms — all state lives in the URL,
 * so it works without JS and every view is shareable. Row selection is a
 * plain POST form.
 */
export function DataTable<R extends Record<string, unknown>>(p: DataTableProps<R>) {
  const { state, params, basePath } = p;
  const info = p.pageInfo ?? offsetPageInfo(state.page, state.pageSize, p.total);
  const pages = info.pageCount;
  const href = (patch: Partial<TableState>) => params.href(basePath, { ...state, ...patch });
  const all = p.cells ? p.columns.map((c) => (p.cells![c.key] && !c.render ? { ...c, render: p.cells![c.key] } : c)) : p.columns;
  const { columns, pinned } = orderPinned(visibleColumns(all, state), p.pinnable === false ? {} : state);
  const keep = (omit: string[]) =>
    [...new URLSearchParams(params.serialize({ ...state, page: 1 }))].filter(([k]) => !omit.includes(k));

  const selection = p.selection && p.rowKey ? p.selection : undefined;
  if (selection && (!selection.action.startsWith('/') || selection.action.startsWith('//'))) throw new Error('DataTable selection.action must be a same-origin path');
  const set = columnWidths(columns, state);
  // Pinned offsets need every width known, so a pinned or resized table uses fixed widths throughout.
  const fixed = pinned.length > 0 || Object.keys(set).length > 0;
  const widthOf = (key: string) => set[key] ?? DEFAULT_PINNED_WIDTH;
  const offsets: Record<string, number> = {};
  let left = selection && pinned.length ? SELECT_COLUMN_WIDTH : 0;
  for (const key of pinned) {
    offsets[key] = left;
    left += widthOf(key);
  }
  const totalWidth = columns.reduce((sum, c) => sum + widthOf(c.key), selection ? SELECT_COLUMN_WIDTH : 0);
  const sticky = (key: string, head: boolean) =>
    key in offsets ? ({ position: 'sticky', left: offsets[key], zIndex: head ? 2 : 1, background: PINNED_BG } as const) : undefined;
  const stickySelect = selection && pinned.length ? ({ position: 'sticky', left: 0, zIndex: 2, background: PINNED_BG } as const) : undefined;

  const groupColumn = p.groupable === false || !state.group ? undefined : all.find((c) => c.key === state.group);
  const groups = groupColumn ? groupRows(p.rows, groupColumn.key, groupColumn.kind) : [{ label: '', rows: p.rows }];
  const span = columns.length + (selection ? 1 : 0);

  const renderRow = (row: R, i: number) => {
    const id = p.rowKey ? String(row[p.rowKey]) : String(i);
    return (
      <tr key={id}>
        {selection && (
          <td style={stickySelect} data-col="_select">
            <input type="checkbox" name={SELECT_FIELD} value={id} aria-label={`Select row ${id}`} />
          </td>
        )}
        {columns.map((c) => (
          <td key={c.key} data-col={c.key} data-kind={c.kind} data-pinned={c.key in offsets ? '' : undefined} style={sticky(c.key, false)}>
            {c.render ? c.render(row) : row[c.key] instanceof Money ? (row[c.key] as Money).format() : formatCellAs(c.kind, row[c.key])}
          </td>
        ))}
      </tr>
    );
  };

  const table = (
    // No cell spacing in fixed layout: pinned offsets are sums of column widths.
    <table style={fixed ? { tableLayout: 'fixed', width: totalWidth, borderSpacing: 0 } : undefined}>
      {p.caption && <caption>{p.caption}</caption>}
      <colgroup>
        {selection && <col data-col="_select" style={fixed ? { width: SELECT_COLUMN_WIDTH } : undefined} />}
        {columns.map((c) => <col key={c.key} data-col={c.key} style={fixed ? { width: widthOf(c.key) } : undefined} />)}
      </colgroup>
      <thead>
        <tr>
          {selection && (
            <th scope="col" style={stickySelect} data-col="_select">
              <input type="checkbox" data-select-all="" aria-label="Select all rows on this page" />
            </th>
          )}
          {columns.map((c) => {
            const active = state.sort === c.key;
            const pin = sticky(c.key, true);
            return (
              <th
                key={c.key}
                scope="col"
                data-col={c.key}
                data-pinned={pin ? '' : undefined}
                aria-sort={active ? (state.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                style={pin ?? (p.resizable ? { position: 'relative' } : undefined)}
              >
                {c.sortable ? (
                  <a href={href({ sort: c.key, dir: active && state.dir === 'asc' ? 'desc' : 'asc', page: 1 })}>{c.label}</a>
                ) : (
                  c.label
                )}
                {p.resizable && (
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Resize ${c.label} column`}
                    aria-valuemin={MIN_COLUMN_WIDTH}
                    aria-valuemax={MAX_COLUMN_WIDTH}
                    aria-valuenow={widthOf(c.key)}
                    tabIndex={0}
                    data-resize={c.key}
                    style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: 8, cursor: 'col-resize', touchAction: 'none' }}
                  />
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      {p.rows.length === 0 ? (
        <tbody><tr><td colSpan={span}>No results</td></tr></tbody>
      ) : (
        groups.map((g, gi) => (
          <tbody key={groupColumn ? `g:${g.label}:${gi}` : 'rows'} data-group={groupColumn ? g.label : undefined}>
            {groupColumn && (
              <tr data-group-header="">
                <th colSpan={span} scope="rowgroup">
                  {groupColumn.label}: {g.label || '—'} ({p.groupCounts?.[g.label] ?? g.rows.length})
                </th>
              </tr>
            )}
            {g.rows.map(renderRow)}
          </tbody>
        ))
      )}
    </table>
  );
  const scroller = fixed ? <div data-pledge-table-scroll="" style={{ overflowX: 'auto' }}>{table}</div> : table;

  return (
    <div data-pledge-datatable="" data-base-path={basePath}>
      {p.columnPicker !== false && (
        <details>
          <summary>Columns</summary>
          <form method="get" action={basePath}>
            {keep(['cols', 'pin', 'group']).map(([k, v], i) => <input key={`${k}${i}`} type="hidden" name={k} value={v} />)}
            {p.columns.map((c) => (
              <div key={c.key} data-column-option={c.key}>
                <label>
                  <input type="checkbox" name="cols" value={c.key} defaultChecked={columns.some((v) => v.key === c.key)} /> {c.label}
                </label>
                {p.pinnable !== false && (
                  <label>
                    <input type="checkbox" name="pin" value={c.key} defaultChecked={pinned.includes(c.key)} /> Pin
                  </label>
                )}
              </div>
            ))}
            {p.groupable !== false && (
              <label>
                Group by{' '}
                <select name="group" defaultValue={groupColumn?.key ?? ''}>
                  <option value="">None</option>
                  {p.columns.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </select>
              </label>
            )}
            <button type="submit">Apply</button>
          </form>
        </details>
      )}
      {p.searchable !== false && (
        <form method="get" action={basePath} role="search">
          <input type="search" name="q" defaultValue={state.q} aria-label="Search" />
          {keep(['q', 'page', 'format']).map(([k, v], i) => <input key={`${k}${i}`} type="hidden" name={k} value={v} />)}
          <button type="submit">Search</button>
        </form>
      )}
      {selection ? (
        <form method="post" action={selection.action} data-pledge-selection="">
          <input type="hidden" name={CSRF_FIELD} value={maskCsrfToken(selection.csrfToken)} />
          {scroller}
          <div role="group" aria-label="Actions for selected rows">
            <span data-selected-count="" aria-live="polite" />
            {selection.actions.map((a) => <button key={a.value} type="submit" name={BULK_FIELD} value={a.value}>{a.label}</button>)}
          </div>
        </form>
      ) : (
        scroller
      )}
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

/**
 * `<DataTable>` plus the browser behaviour that needs JavaScript: dragging
 * (or arrow keys on) a column edge to resize it, "select all", and a live
 * count of selected rows. Everything else already works without it.
 */
export function InteractiveDataTable<R extends Record<string, unknown>>(p: DataTableProps<R>) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => (ref.current ? enhanceDataTable(ref.current) : undefined), []);
  return <div ref={ref}><DataTable resizable {...p} /></div>;
}

export { enhanceDataTable } from './data-table-enhance';

// ROADMAP-2 goals 169, 171: server-rendered, no-JS notification bell and jobs dashboard.
export { NotificationBell, type NotificationBellProps } from './notification-bell';
export { JobsDashboard, type JobsDashboardProps } from './jobs-table';
