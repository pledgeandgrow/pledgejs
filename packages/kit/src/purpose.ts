/**
 * Purpose-bound access (GDPR Art. 5(1)(b), purpose limitation).
 *
 * A field lists what it may be read for:
 *
 *   email: f.email().pii().purpose('account', 'billing'),
 *
 * and a read names its purpose:
 *
 *   const row = await readForPurpose(Customer, raw, 'marketing', { consent });
 *
 * Fields not listed for that purpose are left out of the result, so they
 * cannot be used by mistake. A purpose can also need consent: then the
 * field is returned only when the consent check passes for the data
 * subject. Every read can be recorded (`onRead`) for the audit log.
 *
 * Fields without `.purpose()` are not limited. `strict: true` turns that
 * around for personal data: a `.pii()` field with no `.purpose()` is refused.
 */

import type { AnySchema } from './schema';

export class PurposeError extends Error {
  readonly purpose: string;
  constructor(purpose: string, message: string) {
    super(message);
    this.name = 'PurposeError';
    this.purpose = purpose;
  }
}

export interface PurposeDefinition {
  /** Shown in the privacy manifest and notices. */
  description: string;
  /** GDPR Art. 6 basis. `consent` makes the consent check mandatory. */
  legalBasis: 'consent' | 'contract' | 'legal-obligation' | 'vital-interests' | 'public-task' | 'legitimate-interests';
}

export interface Purposes<P extends string = string> {
  readonly names: readonly P[];
  readonly definitions: Readonly<Record<P, PurposeDefinition>>;
  /** Throws for a purpose that was not declared. */
  assert(purpose: string): asserts purpose is P;
  /** True when reads for this purpose need the data subject's consent. */
  needsConsent(purpose: P): boolean;
}

const PURPOSE_RE = /^[a-z][a-z0-9]*([._-][a-z0-9]+)*$/;

/** Declares the purposes an app processes personal data for, once. */
export function definePurposes<const D extends Record<string, PurposeDefinition>>(definitions: D): Purposes<keyof D & string> {
  const names = Object.keys(definitions) as Array<keyof D & string>;
  if (names.length === 0) throw new Error('definePurposes: declare at least one purpose');
  for (const n of names) {
    if (!PURPOSE_RE.test(n)) throw new Error(`definePurposes: invalid purpose name ${JSON.stringify(n)}`);
    if (!definitions[n].description?.trim()) throw new Error(`definePurposes: purpose "${n}" needs a description`);
  }
  const frozen = Object.freeze({ ...definitions }) as Readonly<Record<keyof D & string, PurposeDefinition>>;
  return {
    names: Object.freeze(names),
    definitions: frozen,
    assert(purpose: string): asserts purpose is keyof D & string {
      if (!Object.hasOwn(frozen, purpose)) throw new PurposeError(purpose, `unknown purpose "${purpose}" (declared: ${names.join(', ')})`);
    },
    needsConsent: (purpose) => frozen[purpose].legalBasis === 'consent',
  };
}

/** Returns true when the data subject has consented to `purpose`. */
export type PurposeConsentCheck = (purpose: string, subject: string | undefined) => boolean | Promise<boolean>;

export interface PurposeReadEvent {
  schema: string;
  purpose: string;
  subject?: string;
  /** Limited fields returned to the caller. */
  released: string[];
  /** Limited fields left out, and why. */
  withheld: Array<{ field: string; reason: 'purpose' | 'consent' }>;
}

export interface ReadForPurposeOptions {
  /** The declared purposes; when given, an undeclared purpose throws. */
  purposes?: Purposes;
  /** Consent check. Required when the purpose's legal basis is `consent`. */
  consent?: PurposeConsentCheck;
  /** The data subject the row is about. Defaults to the row's `ownerColumn` value. */
  subject?: string;
  /** Refuse schemas that have a `.pii()` field without `.purpose()`. */
  strict?: boolean;
  /** Called for every read, e.g. to write the audit log. */
  onRead?: (event: PurposeReadEvent) => void | Promise<void>;
}

/** Fields of `schema` that may be read for `purpose` (unlimited fields included). */
export function fieldsForPurpose(schema: AnySchema, purpose: string): string[] {
  return schema.fieldNames.filter((k) => {
    const allowed = schema.fields[k].config.purposes;
    return allowed === undefined || allowed.includes(purpose);
  });
}

/** `.pii()` fields with no `.purpose()`: what `strict` refuses. */
export function unboundPiiFields(schema: AnySchema): string[] {
  return schema.piiFields.filter((k) => schema.fields[k].config.purposes === undefined);
}

/**
 * Returns a copy of `row` holding only what may be read for `purpose`.
 * Fields limited to other purposes are removed (the key is absent, not
 * `null`, so a missing value cannot be mistaken for an empty one).
 */
export async function readForPurpose<R extends Record<string, unknown>>(
  schema: AnySchema,
  row: R,
  purpose: string,
  options: ReadForPurposeOptions = {},
): Promise<Partial<R>> {
  if (!PURPOSE_RE.test(purpose)) throw new PurposeError(purpose, `invalid purpose ${JSON.stringify(purpose)}`);
  options.purposes?.assert(purpose);
  if (options.strict) {
    const unbound = unboundPiiFields(schema);
    if (unbound.length) throw new PurposeError(purpose, `${schema.name}: personal fields without .purpose(): ${unbound.join(', ')}`);
  }
  const subject = options.subject
    ?? (schema.options.ownerColumn && typeof row[schema.options.ownerColumn] === 'string' ? (row[schema.options.ownerColumn] as string) : undefined);
  const needsConsent = options.purposes ? options.purposes.needsConsent(purpose) : false;
  if (needsConsent && !options.consent) {
    throw new PurposeError(purpose, `purpose "${purpose}" is based on consent: pass a consent check to readForPurpose()`);
  }
  // One consent decision per read: it covers every field limited to this purpose.
  let consented: boolean | undefined;
  const hasConsent = async (): Promise<boolean> => {
    if (consented === undefined) consented = options.consent ? (await options.consent(purpose, subject)) === true : true;
    return consented;
  };

  const out: Record<string, unknown> = {};
  const event: PurposeReadEvent = { schema: schema.name, purpose, ...(subject !== undefined ? { subject } : {}), released: [], withheld: [] };
  const known = new Set<string>(schema.fieldNames);
  for (const [key, value] of Object.entries(row)) {
    const allowed = known.has(key) ? schema.fields[key].config.purposes : undefined;
    if (allowed === undefined) { out[key] = value; continue; }
    if (!allowed.includes(purpose)) { event.withheld.push({ field: key, reason: 'purpose' }); continue; }
    if ((needsConsent || options.consent) && !(await hasConsent())) { event.withheld.push({ field: key, reason: 'consent' }); continue; }
    out[key] = value;
    event.released.push(key);
  }
  await options.onRead?.(event);
  return out as Partial<R>;
}

/** `readForPurpose` over a list. Consent is checked per row (rows can belong to different people). */
export async function readAllForPurpose<R extends Record<string, unknown>>(
  schema: AnySchema,
  rows: readonly R[],
  purpose: string,
  options: ReadForPurposeOptions = {},
): Promise<Array<Partial<R>>> {
  const out: Array<Partial<R>> = [];
  for (const row of rows) out.push(await readForPurpose(schema, row, purpose, options));
  return out;
}

/** Which purposes each limited field serves: the input for a privacy notice or the privacy manifest. */
export function purposeSummary(schemas: readonly AnySchema[]): Array<{ table: string; field: string; purposes: string[] }> {
  return schemas.flatMap((schema) =>
    schema.purposeFields.map((field) => ({ table: schema.name, field, purposes: [...schema.fields[field].config.purposes!] })));
}
