# Audit Log Erasure — Design Proposal

**Status**: implemented on `feat/audit-log-erasure` (permission, contracts, `erasureQueryBuilder.ts`, `AuditService.erasureAuditLogs`, tombstone, controller + OpenAPI, e2e tests). Supersedes the earlier challenge/research working notes, whose findings are folded into §1, §5, and §9.
**Scope**: DELETE API for erasing `audit_logs` rows containing a specific user's data (GDPR-style erasure), plus the shared predicate machinery it should be built on.

## 1. Problem & review of the raw proposal

Raw proposal: `DELETE /api/audit-logs/user/:entityType?<entityProperty1>=value1&<entityProperty2.subproperty>=value2` + `dryRun`.

Findings from the existing machinery:

- `AuditService.listAuditLogs` filters through `buildFilterCondition(field, filter, columnMap, logger)` (`src/utils/queryBuilder.ts`). **Unknown fields return `null` and are silently dropped by callers.** Acceptable for a GET, but a **destructive footgun for DELETE**: a typo'd property silently vanishes from the predicate and the survivor could match far more rows — deleting the whole audit table on a typo. A generic erasure endpoint must *fail closed*.
- `buildFilterCondition` only supports the flat `columnMap` (`id, userId, action, entityId, entityType, projectId, createdAt`). It cannot express JSONB nested paths (`oldEntity.profile.email`), the core of the use case.
- `listParamsSchema`'s bracket-notation `filters` (qs `allowDots`) does parse nested objects, but reusing it imports the same silent-drop semantics and the `like/in/between` operator surface — none of which a destructive op needs.
- `:entityType` in the path is a **filter value, not a routing discriminator** — it belongs in the predicate.

**Conclusion**: don't reuse the list filter DSL. Build a purpose-built, strict *erasure predicate* language: typed column allowlist + validated JSONB paths, AND-combined, mandatory non-empty, unknown keys rejected by Zod `.strict()`.

## 2. Route contract (recommended)

```
DELETE /api/audit-logs
Content-Type: application/json
```

- Collection-level DELETE on the existing `/api/audit-logs` resource (owned by `AuditController`). No `/user/:entityType` segment.
- **Predicate in the request body**: dotted JSONB paths, repeated predicates, and `dryRun` are awkward and length-limited in URLs; `express.json()` already runs globally (10 mb limit).
- Registered in `AuditController.registerRoutes()` alongside the existing GET, with a `RouteConfig` in `getOpenAPIPaths()`.

Request body:

```json
{
  "predicates": [
    { "field": "entityType", "value": "user" },
    { "field": "entityId", "value": "usr_123" }
  ],
  "dryRun": false,
  "expectedCount": 42,
  "reason": "GDPR erasure request #1234"
}
```

OR-composition is **deliberately not supported** (see §8). "Erase everything about identity X" = one DELETE call per identity anchor; each call is audited.

Response — `200 OK`: `{ "deleted": 42, "dryRun": false }`. `204` is rejected: the client always needs the count.

## 3. Zod schemas (`src/http/contracts/audit.ts` additions)

```ts
/** Predicate matching an audit_logs typed column by exact value */
const erasureColumnPredicateSchema = z.union([
  z.object({
    field: z.literal('entityType').describe('Match the entity_type column exactly'),
    value: z.string().min(1).describe('Exact entity type value (e.g. "user", "operator")'),
  }),
  z.object({
    field: z.literal('entityId').describe('Match the entity_id column exactly'),
    value: z.string().min(1).describe('Exact entity ID of the erased subject'),
  }),
  z.object({
    field: z.literal('userId').describe('Match the user_id column (operator who acted) exactly'),
    value: z.string().min(1).describe('Exact operator user ID'),
  }),
  z.object({
    field: z.literal('projectId').describe('Match the project_id column exactly'),
    value: z.string().min(1).describe('Exact project ID scoping the erasure'),
  }),
  z.object({
    field: z.literal('action').describe('Match the action column exactly'),
    value: z.string().min(1).describe('Exact action value (CREATE/UPDATE/DELETE/...)'),
  }),
  z.object({
    field: z.literal('createdAt').describe('Match created_at within a bound'),
    op: z.enum(['eq', 'gt', 'gte', 'lt', 'lte']).describe('Comparison operator against the timestamp'),
    value: z.string().describe('ISO 8601 timestamp (converted via convertToDateIfIsoString)'),
  }),
]).openapi('ErasureColumnPredicate').describe('Exact-match predicate on a typed audit_logs column');

/** Predicate matching a dotted path inside oldEntity/newEntity JSONB */
const erasureJsonbPredicateSchema = z.object({
  field: z.enum(['oldEntity', 'newEntity'])
    .describe('Which JSONB snapshot column to inspect'),
  path: z.string()
    .regex(/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+){0,2}$/)
    .describe('Dotted property path into the JSONB snapshot (max 3 segments, identifiers only, e.g. "profile.email")'),
  op: z.enum(['eq', 'like'])
    .describe('Comparison on the extracted string value: eq (exact), like (SQL LIKE — client must include % wildcards)'),
  value: z.string()
    .describe('String value to compare against (JSONB values are compared as extracted text)'),
}).openapi('ErasureJsonbPredicate').describe('Predicate matching a nested property inside oldEntity/newEntity');

/** Request body for the audit-log erasure endpoint */
export const auditErasureRequestSchema = z.object({
  predicates: z.array(z.union([erasureColumnPredicateSchema, erasureJsonbPredicateSchema]))
    .min(1)
    .max(10)
    .describe('Non-empty AND-combined list of erasure predicates. At least one must target a typed column (entityType/entityId/userId/projectId/action/createdAt); JSONB-only predicates are rejected'),
  dryRun: z.boolean().default(false)
    .describe('When true, counts matching rows without deleting or writing a tombstone'),
  expectedCount: z.number().int().min(0).optional()
    .describe('Optional optimistic guard: if the live match count differs (non-dry-run), the erasure aborts with 409'),
  reason: z.string().min(3).max(500).optional()
    .describe('Human-readable justification recorded in the audit tombstone'),
}).strict()
  .openapi('AuditErasureRequest')
  .describe('Body for DELETE /api/audit-logs — erases audit rows matching all predicates');

/** Response for the audit-log erasure endpoint */
export const auditErasureResponseSchema = z.object({
  deleted: z.number().int().min(0)
    .describe('Number of audit log rows deleted (or counted, when dryRun is true)'),
  dryRun: z.boolean()
    .describe('Whether this was a dry run (count only, nothing deleted)'),
}).openapi('AuditErasureResponse');

export type ErasureColumnPredicate = z.infer<typeof erasureColumnPredicateSchema>;
export type ErasureJsonbPredicate = z.infer<typeof erasureJsonbPredicateSchema>;
export type AuditErasureRequest = z.infer<typeof auditErasureRequestSchema>;
export type AuditErasureResponse = z.infer<typeof auditErasureResponseSchema>;
```

`.strict()` is essential: unknown/misspelled fields become a **400**, never a silently dropped predicate component.

## 4. Service method (`src/services/AuditService.ts` additions)

```ts
export interface AuditErasureOptions {
  predicates: Array<ErasureColumnPredicate | ErasureJsonbPredicate>;
  dryRun: boolean;
  expectedCount?: number;
  reason?: string;
}

/**
 * Erases audit log rows matching all predicates (AND), writing a hashed tombstone row
 * in the same transaction. Enforces: non-empty predicates, at least one typed-column
 * anchor, optional expectedCount guard, and a hard match cap.
 */
async erasureAuditLogs(
  options: AuditErasureOptions,
  context: RequestContext
): Promise<{ deleted: number; dryRun: boolean }>
```

1. `this.requirePermission(context, PERMISSIONS.AUDIT_ERASURE)` — defense in depth, `context` required (repo convention).
2. Re-assert the Zod invariants service-side: `predicates.length > 0`, at least one typed-column predicate; else `InvalidOperationError` (400).
3. `dryRun` → count with `countRows(auditLogs, where)` and return `{ deleted: count, dryRun: true }`. No writes, no tombstone.
4. Real run — `db.transaction(async (tx) => { ... })` containing, in order:
   a. Transaction-scoped count (`tx.select count(*)` — **not** the global-`db` `countRows` helper, so the checks see the same snapshot the DELETE runs against; audit inserts are fire-and-forget from live traffic, an outside check could be stale).
   b. `liveCount > MAX_ERASURE_BATCH` (proposed 50 000) → `ConflictError`: "matches N rows; narrow the predicate (add projectId or a createdAt bound)". A single txn deleting millions of rows bloats WAL and holds locks far too long.
   c. `expectedCount !== undefined && liveCount !== expectedCount` → `ConflictError` (409).
   d. `DELETE ... WHERE <where>` with `.returning()`, then insert the tombstone (§7) **iff rows were deleted**. Zero-match runs write nothing — keeps idempotent re-runs quiet.
   Residual race: a concurrent insert between the in-txn count and the DELETE statements (READ COMMITTED) — acceptable for a rare, super_admin-only compliance op; the response reports the authoritative `deletedRows.length`.

Controller handler (thin, follows `asyncHandler` + `checkPermissions` conventions):

```ts
router.delete('/api/audit-logs', asyncHandler(this.eraseAuditLogs.bind(this)));

private async eraseAuditLogs(req: Request, res: Response): Promise<void> {
  checkPermissions(req, [PERMISSIONS.AUDIT_ERASURE]);
  const body = auditErasureRequestSchema.parse(req.body);
  const result = await this.auditService.erasureAuditLogs(body, req.context);
  res.status(200).json(result);
}
```

## 5. SQL strategy for JSONB nested paths

New file `src/utils/erasureQueryBuilder.ts`:

```ts
export function buildErasureCondition(
  predicates: Array<ErasureColumnPredicate | ErasureJsonbPredicate>,
  typedColumns: Record<string, AnyColumn>,   // same columnMap shape as listAuditLogs
  jsonbColumns: Record<string, AnyColumn>,   // { oldEntity: auditLogs.oldEntity, newEntity: auditLogs.newEntity }
): SQL   // throws ErasurePredicateError on unknown field/segment — never returns null
```

Typed-column predicates map to drizzle helpers (`eq`, `gte`, …), reusing `convertToDateIfIsoString`. **No silent drops** — unknown field, bad path segment, unsupported op → throw. That's the single most important difference from `buildFilterCondition`.

JSONB path matching uses Postgres `#>>` (path → text) with the path as a **bound parameter**:

```ts
// segments: string[] already validated against /^[A-Za-z0-9_]+$/ (max 3)
const pathText = `{${segments.join(',')}}`;   // safe: identifiers only, no quotes/braces possible

// eq:   sql`(${jsonbCol} #>> ${pathText}::text[]) = ${value}`;
// like: sql`(${jsonbCol} #>> ${pathText}::text[]) LIKE ${value}`;
```

Drizzle parameterizes every interpolated `${...}` in `sql` templates, so `pathText` and `value` are bound parameters — **no injection surface**. The regex allowlist is defense-in-depth that also guarantees a segment can't break the `{...}` array-literal syntax. (`sql.raw` must never be used here.) Precedent: `UserService.ts:118` already does `sql`(${users.profile}->>'name') ilike ${searchTerm}``.

`#>>` chosen over `@>` containment because `@>` on `{"profile":{"email":"x"}}` compares whole subtrees and fails for scalar leaves — wrong semantics for "profile.email equals X"; `#>>` gives predictable exact-text comparison, which is what an erasure receipt must be.

**Indexing**: `audit_logs` has only `idx_audit_logs_project_id` and `idx_audit_logs_created_at`; any JSONB-path predicate is a seqscan. Recommendation: **do not add GIN now** — write-amplification on a hot table for a rare admin op. The typed-column anchor requirement + cap + optional `createdAt` bounds keep the scan bounded. If a specific path becomes hot, add a targeted expression index later: `CREATE INDEX ... ON audit_logs ((old_entity #>> '{profile,email}'))` — per-expression indexes beat GIN for known erasure paths and cost less.

## 6. RBAC (`src/permissions.ts`)

```ts
AUDIT_READ: 'audit:read',
AUDIT_ERASURE: 'audit:erasure',   // NEW
```

- **Granted to `super_admin` only** — no role-list edit needed (`super_admin` is `Object.values(PERMISSIONS)`).
- Explicitly **not** granted to `content_manager`, `support`, `developer`, `viewer`. Erasing the audit trail is compliance-grade destructive; it must be rarer and more privileged than `USER_DELETE`. `audit:erasure` matches the domain language and avoids implying generic row-delete.
- Enforced in both layers: `checkPermissions` in the controller + `requirePermission` in the service.

## 7. Self-auditing: the tombstone row

Written inside the same transaction as the DELETE, via the `tx` handle (not `auditService.logChange`):

```ts
await tx.insert(auditLogs).values({
  id: generateId(ID_PREFIXES.AUDIT),
  userId: context.operatorId,          // who ordered the erasure (operators are not erased here)
  action: 'AUDIT_ERASURE',
  entityType: 'audit_log',
  entityId: erasureId,                 // fresh id for the tombstone itself, NOT the erased subject's id
  projectId: tombstoneProjectId,       // predicate's projectId if the erasure was project-scoped, else null
                                       // (structural scope, not PII — lets project-scoped audit views surface the tombstone)
  oldEntity: {
    // predicate structure preserved, values hashed — proves what was erased without repeating PII
    predicates: predicates.map(redactPredicateValue), // {field, path?, op, value: '[redacted:sha256:<12 hex>]'}
    matchCount: count,
    reason: options.reason ?? null,
  },
  newEntity: null,
});
```

- **Hashing**: `sha256(value)` (node `crypto`) truncated to 12 hex chars. Correlation ("was the row for email X erased?") works by hashing the same identifier offline and comparing; the tombstone never stores plaintext. Keyed HMAC with `MASTER_ENCRYPTION_KEY` is **optional hardening** against offline dictionary attacks on low-entropy values like emails — but the design must work without it (key is optional in this repo; fall back to plain sha256 + warn).
- **Plaintext fields**: `entityType`, `action`, `createdAt`, and `projectId` are structural/schema vocabulary, not person-identifying, and stay plaintext (projectId already appears un-hashed in every project-scoped audit row). Only `entityId`, `userId`, and JSONB predicate values are hashed.
- Hashed values never match the plaintext erasure predicate, so re-running the erasure doesn't re-match tombstones.
- `dryRun: true` writes nothing at all. `deleted === 0` on a real run: no tombstone, pino one-liner only.

**Actor identity**: the tombstone `userId` is always `context.operatorId` from the verified JWT — machine-driven erasure must use a dedicated service-account operator (attributable, independently revocable). `'system'` (`SYSTEM_CONTEXT`) and API-key identities are not valid actors for erasure: the API-key path carries features, not RBAC roles, so `checkPermissions` rejects it with 401 before the service is reached; `SYSTEM_CONTEXT` is internal-call-only and unattributable. Note `audit_logs.userId` has no DB-level FK (the `operators` link at `schema.ts:872-877` is a Drizzle relation only), so a bad actor value would not crash but would silently null out operator-attribution joins — another reason to require real JWT identities.

## 8. Idempotency, response, and what was intentionally left out

- **Idempotent by construction**: replaying the same body after success returns `200 { deleted: 0, dryRun: false }`. `expectedCount` (from a prior `dryRun`) makes execution a compare-and-swap against drift (409 on mismatch).
- **Response**: always `200 { deleted, dryRun }`. No pagination, no per-row detail (would leak the erased data back out).
- **OR-composition excluded**: `anyOf`/`combine:'any'` is a footgun (one weak predicate → whole table). Multiple identity anchors = multiple calls, each individually authorized and tombstoned.
- **Batched looping excluded** (v1): hard cap + `createdAt` narrowing beats unbounded server-side loops for a rare compliance op. Add later only on real demand.
- **Generic per-table erasure framework deferred**: the *builder* is factored table-agnostic (`typedColumns` + `jsonbColumns` params, throws-not-nulls), but there is no `ErasureService` registry, no shared route, no cross-table transaction. When `issues` (or similar) needs erasure, the same `erasureQueryBuilder.ts` + body-schema pattern gets its own controller/service pair. Share the *predicate compiler*, not the *policy* — per-table differences (permission name, cap, tombstone shape) live in policy.

**Edge cases**: empty `predicates` → 400 (Zod `.min(1)` + service re-assert); unknown/misspelled field → 400 (`.strict()`), never silently dropped; JSONB-only predicates → 400; path >3 segments / non-identifier chars / quotes / braces → 400; count 0 → 200 `{deleted: 0}` no tombstone; count > cap or `expectedCount` mismatch → 409 nothing deleted; erasing the erasing operator's own rows → allowed; tombstone insert failure → txn rolls back the DELETE.

## 8a. Erasure recipes per logged operation type

Audit rows differ by the operation that created them; the predicates that find a given user's data differ accordingly:

| Logged operation | Row shape | Erasure predicate |
|---|---|---|
| User created/updated/deleted (`UserService.ts:47,177,315`) | `entityType='user'`, `entityId=<userId>`, profile JSONB in `oldEntity`/`newEntity` | `{field:'entityType', value:'user'}` + `{field:'entityId', value:'<userId>'}` — one call |
| Conversation created/deleted (`ConversationService.ts:82,518`) | `entityType='conversation'`, `entityId=<conversationId>`, `userId`/`stageVars`/`metadata` inside the JSONB row snapshot | JSONB match on `userId` — see OR-composition note below |
| Operator actions (any operator CRUD) | `audit_logs.userId` = *operator* id | Not matched by user-erasure calls; only a deliberate `{field:'userId',...}` predicate touches it (super_admin-only, tombstoned) |
| Config entities (agents, tools, guardrails, …) | No end-user data in snapshots | Out of scope |

**OR-composition consequence**: conversation rows carry the user id in `newEntity` (CREATE rows) and in `oldEntity` (DELETE rows). Since composition is AND-only (§8), erasing *all* of a user's conversation audit rows takes **two calls** — one with `{field:'newEntity', path:'userId', op:'eq', value:X}`, one with `{field:'oldEntity', path:'userId', op:'eq', value:X}`. Idempotency (§8) makes the pair safe to replay; each call is independently authorized, capped, and tombstoned. The JSONB approach also works on rows orphaned by the conversation cascade (conversation rows already gone), which an entityId-based workflow could not cover.

**`expectedCount` workflow** (CAS guard): preview with `dryRun:true` → review count → execute with `expectedCount:<that count>`. Audit inserts are fire-and-forget from live traffic, so the live count may drift between preview and execution; on mismatch the erasure aborts with 409 and deletes nothing. Optional — omitting it deletes whatever matches at execution time.

**`reason` rules**: free text stored only in the tombstone's `oldEntity.reason` (queryable via `GET /api/audit-logs`). It is **plaintext by design** — operators must never put user identifiers or other PII in it, or the tombstone re-inserts the data being erased.

## 9. Alternatives considered

1. **Raw proposal reusing `listParamsSchema`/`buildFilterCondition`** — rejected: silent field drops can *widen* a destructive predicate toward a full-table delete; flat `columnMap` can't express `oldEntity.profile.email`; `:entityType` in the path is a filter value, not a sub-resource; URL encoding for repeated nested predicates is fragile and length-limited.
2. **`POST /api/audit-logs/erase` instead of `DELETE` with a body** — semantically defensible (it's a command; some proxies strip DELETE bodies), but forks the resource model for no functional gain on an internal admin API. Kept as fallback if a proxy issue ever appears — body schema and service are unchanged either way.
3. **ID-based erasure** (list matching IDs via existing GET filters, then DELETE with explicit id array) — safest and most auditable; worth keeping as a *client workflow* over dryRun for small match sets, but rejected as the only API because bulk GDPR erasure can't round-trip scattered IDs through the client.
4. **Redaction (`UPDATE oldEntity/newEntity → {}`) instead of DELETE** — preserves row count/timestamps/operator IDs and partially defeats the erasure goal while adding an update path. DELETE + tombstone is cleaner.
5. **GIN index on `old_entity`/`new_entity` now** — rejected: write-amplification on a hot table for a rare op (§5).
6. **Generic `ErasureService` registry across all tables now** — deferred (§8): premature; share the builder, not the policy.

---

## Summary of recommendation

- **Route**: `DELETE /api/audit-logs` with a strict JSON body (`predicates[]`, `dryRun`, optional `expectedCount`, `reason`); drop the `:entityType` path segment and the query-string DSL. Response `200 { deleted, dryRun }`.
- **Why not reuse the list filter DSL**: `buildFilterCondition` silently drops unknown fields — fatal for a destructive endpoint — and can't express JSONB paths. New strict predicate language with `.strict()` Zod objects, AND-only composition, mandatory ≥1 typed-column anchor, max 10 predicates.
- **JSONB matching**: validated dotted paths (≤3 identifier segments) compiled to `col #>> '{a,b,c}'::text[]` as a bound parameter via drizzle `sql` — parameterized, no injection, no `sql.raw`; ops `eq/like` on extracted text. No GIN index; optional per-expression indexes later.
- **Guardrails**: shared predicate builder for COUNT and DELETE (same code path), 50k hard cap → 409 on overflow, optional `expectedCount` CAS guard from dryRun preview, single transaction containing DELETE + tombstone insert.
- **RBAC**: new `AUDIT_ERASURE: 'audit:erasure'` in `src/permissions.ts`, super_admin only (falls out of `Object.values(PERMISSIONS)`); enforced in both controller (`checkPermissions`) and service (`requirePermission` with required `context`).
- **Self-audit**: tombstone row (`action: 'AUDIT_ERASURE'`, `entityType: 'audit_log'`) in the same txn, storing the predicate structure with sha256-redacted values (optional HMAC with `MASTER_ENCRYPTION_KEY`), `matchCount`, and `reason`; written only when `deleted > 0` and not on dryRun.
- **Factoring**: new `src/utils/erasureQueryBuilder.ts` exposing `buildErasureCondition(predicates, typedColumns, jsonbColumns)` — table-agnostic and throw-not-null — but no generic ErasureService registry yet; per-table erasure endpoints should later reuse the builder with their own controller/service/policy.
