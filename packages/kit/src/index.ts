/**
 * @pledgestack/kit — the PledgeStack app toolkit (ROADMAP section E).
 * React components live in `@pledgestack/kit/react`.
 */

export { Money, MoneyError, parseMoney, currencyExponent } from './money';
export {
  defineSchema, f, Field, Schema, quoteIdent, unflattenForm, MAX_ARRAY_ITEMS,
  type FieldPath, type TypedErrors, type InferOutput,
  type FieldKind, type FieldConfig, type FieldResult, type InferRow, type InferInput, type ValidationErrors,
  type ParseResult, type FormFieldDescriptor, type SqlDialect, type SchemaOptions, type AnySchema,
} from './schema';
export {
  defineSearchParams, sp, SearchParamsError,
  type SearchParam, type SearchParamsDef, type InferSearchParams, type SearchInput, type NumberParamOpts,
  type SearchParamIssue, type SearchParamsResult,
} from './search-params';
export {
  definePermissions, createCan, permissionMatches, httpErrorResponse,
  HttpError, ForbiddenError, UnauthorizedError,
  type Actor, type Permissions, type PermissionsConfig,
} from './permissions';
export {
  createAuditLog, auditDiff, getDefaultAuditLog, setDefaultAuditLog, MemoryAuditSink, REDACTED, actionAuditHook,
  GENESIS_HASH, auditEntryHash, verifyAuditChain, readAuditLogFile, jsonlAuditSink,
  type AuditEvent, type AuditSink, type AuditLog, type AuditLogOptions, type AuditChainResult, type FrameworkActionAuditEvent,
} from './audit';
export {
  action, formResponse, issueCsrfToken, verifyCsrf, parseCookies,
  issueActionToken, verifyActionToken, memoryReplayStore, type ReplayProtection, type ReplayStore,
  CSRF_COOKIE, CSRF_FIELD, CSRF_HEADER, SUBMISSION_FIELD, CONFIRM_FIELD, FORM_FETCH_HEADER,
  type Action, type ActionContext, type ActionDefinition, type ActionResult,
} from './action';
export {
  sniffContentType, createUploader, localDiskStorage, memoryStorage, isValidStorageKey,
  signDownloadUrl, verifyDownloadUrl, downloadHandler, UploadError,
  type SniffedType, type StorageDriver, type StoredObject, type UploadOptions, type IncomingFile,
} from './uploads';
export {
  webhook, stripeScheme, genericHmacScheme, memoryIdempotencyStore, stripeSignatureHeader, genericSignatureHeaders, WebhookError,
  type IdempotencyStore, type WebhookEvent, type WebhookScheme, type WebhookOptions,
} from './webhooks';
export {
  createQueue, job, getDefaultQueue, memoryJobBackend, backoffDelay,
  type JobBackend, type JobRecord, type JobHandle, type RetryPolicy, type QueueOptions, type Queue,
} from './jobs';
export {
  createMailer, defineEmail, devInbox, fileTransport, smtpTransport, html, escapeHtml,
  type EmailMessage, type EmailTemplate, type EmailTransport, type SmtpClient, type MailerOptions,
} from './email';
export {
  sql,
  postgresAdapter, sqliteAdapter, openPostgres, openSqlite, toSqlitePlaceholders, SqlQueryError,
  type SqlQuery, type Database, type PgQueryable, type PgPoolLike, type SqliteLike, type SqliteStatementLike,
} from './db';
export { runMigrations, loadMigrations, migrationChecksum, MIGRATIONS_TABLE, type Migration, type MigrationResult } from './migrations';
export {
  tenantScope, GLOBAL_SCOPE, isTenantScope, createRepository, TenantScopeError, MAX_PAGE_SIZE, type RepositoryOptions,
  type TenantScope, type GlobalScope, type Scope, type Repository, type ListOptions,
} from './tenancy';
export {
  tableParams, toCsv, csvResponse, loadTable, formatCell, visibleColumns, MAX_EXPORT_ROWS,
  type TableParams, type TableState, type TableColumn,
} from './data-table';
export { exportRows, csvStream, xlsxStream, exportResponse, MAX_STREAM_EXPORT_ROWS } from './table-export';
export {
  encryptField, decryptField, isEncryptedValue, fieldKeyId, staticFieldKeyring, kmsFieldKeyring, memoryWrappedKeyStore,
  FieldDecryptionError, FIELD_CIPHER_PREFIX,
  type FieldKeyring, type KmsClient, type WrappedKeyStore,
} from './field-encryption';
export { awsKms, gcpKms, azureKeyVault, type AwsKmsLike, type AwsCommandCtor, type GcpKmsLike, type AzureCryptoLike } from './kms';
export { createQueryClient, hashKey, type QueryClient, type QueryKey, type QueryOptions, type OptimisticUpdate } from './query-cache';
export {
  schemaDataCollector,
  type OwnedDataCollector, type OwnedDataRecord, type SchemaDataCollectorOptions,
} from './gdpr';
// ROADMAP-2 goal 134: resumable uploads (server handler + browser client).
export { createResumableUploads, memoryChunkStore, type ChunkStore, type UploadSession, type ResumableOptions } from './upload-resumable';
export { uploadFile, UploadFailedError, type UploadFileOptions, type UploadProgress } from './upload-client';
// ROADMAP-2 goals 135-136: typed API routes, typed client, OpenAPI 3.1.
export {
  apiRoute, apiManifest, createApiClient, openApiDocument, fieldJsonSchema, ApiError, paged, type PagedOutput,
  type ApiRoute, type ApiRouteDef, type ApiClient, type ApiManifest, type ApiHandlerInput, type Wire,
} from './api-route';
// ROADMAP-2 goal 137: real-time subscriptions with auth, permission and tenant checks.
export { createRealtime, connectRealtime, type Realtime, type RealtimeOptions, type RealtimeIdentity, type RealtimeConnection, type RealtimeSocket } from './realtime';
// ROADMAP-2 goal 138: pagination shared by loaders, DataTable and API routes.
export {
  paginate, paginateAll, pageParams, cursorParams, pageHref, offsetPageInfo,
  type Page, type PageInfo, type OffsetPageInfo, type CursorPageInfo, type PageRequest,
} from './pagination';
export { CursorError, type ListResult } from './tenancy';
