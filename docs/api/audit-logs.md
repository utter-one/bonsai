# Audit Logs

Audit logs track all create, update, and delete operations performed on entities in the system.

**Tag:** `Audit Logs`

Most audit log endpoints require the `audit:read` permission. The [erasure endpoint](#erase-audit-logs) requires `audit:erasure`.

In addition, most entity types expose audit logs at their own path:

```
GET /api/operators/:id/audit-logs
GET /api/projects/:id/audit-logs
GET /api/projects/:projectId/stages/:id/audit-logs
GET /api/projects/:projectId/agents/:id/audit-logs
GET /api/projects/:projectId/classifiers/:id/audit-logs
GET /api/projects/:projectId/context-transformers/:id/audit-logs
GET /api/projects/:projectId/tools/:id/audit-logs
GET /api/projects/:projectId/global-actions/:id/audit-logs
GET /api/projects/:projectId/guardrails/:id/audit-logs
GET /api/projects/:projectId/sample-copies/:id/audit-logs
GET /api/projects/:projectId/copy-decorators/:id/audit-logs
GET /api/projects/:projectId/conversations/:id/audit-logs
GET /api/projects/:projectId/users/:id/audit-logs
GET /api/projects/:projectId/api-keys/:id/audit-logs
GET /api/projects/:projectId/scenarios/:id/audit-logs
GET /api/projects/:projectId/testers/:id/audit-logs
GET /api/projects/:projectId/knowledge/categories/:id/audit-logs
GET /api/projects/:projectId/knowledge/items/:id/audit-logs
GET /api/issues/:id/audit-logs
GET /api/providers/:id/audit-logs
GET /api/environments/:id/audit-logs
```

## List Audit Logs

```http
GET /api/audit-logs
```

**Required permission:** `audit:read`

Supports [pagination & filtering](./pagination).

**Common Filters**

| Filter | Description |
|--------|-------------|
| `entityType` | Filter by entity type (e.g., `operator`, `agent`, `stage`) |
| `action` | Filter by action: `CREATE`, `UPDATE`, `DELETE` |
| `userId` | Filter by operator who performed the action |
| `entityId` | Filter by the affected entity's ID |
| `createdAt` | Filter by timestamp (supports operators: `gte`, `lte`, `between`) |

**Response** `200 OK`

```json
{
  "items": [
    {
      "id": "audit-123",
      "userId": "operator@example.com",
      "action": "UPDATE",
      "entityId": "agent-1",
      "entityType": "agent",
      "oldEntity": { "name": "Old Name" },
      "newEntity": { "name": "New Name" },
      "createdAt": "2025-01-15T10:00:00.000Z"
    }
  ],
  "total": 100,
  "offset": 0,
  "limit": 20
}
```

## Audit Log Response

| Field | Type | Nullable | Description |
|-------|------|----------|-------------|
| `id` | `string` | No | Unique audit log identifier |
| `userId` | `string` | Yes | Operator who performed the action |
| `action` | `string` | No | `CREATE`, `UPDATE`, `DELETE`, or `AUDIT_ERASURE` |
| `entityId` | `string` | No | ID of the affected entity |
| `entityType` | `string` | No | Type of entity (e.g., `operator`, `agent`, `stage`) |
| `oldEntity` | `object` | Yes | Entity state before the change (`null` for CREATE) |
| `newEntity` | `object` | Yes | Entity state after the change (`null` for DELETE) |
| `projectId` | `string` | Yes | Project ID the entity belongs to |
| `createdAt` | `string` | No | ISO 8601 timestamp |

## Erase Audit Logs

```http
DELETE /api/audit-logs
Content-Type: application/json
```

**Required permission:** `audit:erasure` (granted to `super_admin` only)

Erases audit log rows matching **all** predicates (AND-combined), for GDPR-style erasure of user data from the audit trail. Every successful erasure writes a [tombstone](#erasure-tombstones) recording that it happened, without re-storing the erased values.

### Request Body

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `predicates` | `array` | Yes | 1–10 predicates, AND-combined. At least one must target a typed column; JSONB-only predicates are rejected |
| `dryRun` | `boolean` | No | When `true`, counts matching rows without deleting or writing a tombstone (default `false`) |
| `expectedCount` | `integer` | No | Optimistic guard: aborts with `409` (deleting nothing) if the live match count differs — pass the count from a prior `dryRun` |
| `reason` | `string` (3–500 chars) | No | Justification stored in the tombstone. Must not contain user identifiers or other PII — it is stored as plaintext |

Unknown or misspelled fields are rejected with `400` — predicates are never silently dropped.

### Predicates

**Typed-column predicates** match `entityType`, `entityId`, `userId`, `projectId`, or `action` exactly; `createdAt` supports range operators:

```json
{ "field": "entityType", "value": "user" }
{ "field": "entityId", "value": "user-123" }
{ "field": "createdAt", "op": "lt", "value": "2024-01-01T00:00:00Z" }
```

**JSONB predicates** match a nested value inside the `oldEntity` / `newEntity` snapshots. The path is dot-separated, max 3 identifier segments:

```json
{ "field": "newEntity", "path": "profile.email", "op": "eq", "value": "user@example.com" }
```

| Operator | Applies to | Description |
|----------|-----------|-------------|
| `eq` | typed columns, JSONB | Exact match (JSONB values compared as extracted text) |
| `gt`, `gte`, `lt`, `lte` | `createdAt` only | Timestamp range bound |
| `like` | JSONB only | SQL `LIKE` — include `%` wildcards in the value |

> **Note:** the `userId` column records the **operator** who performed the action, not the end user. Matching it deletes attribution evidence. An end user's identity inside conversation audit rows lives in the JSONB snapshots — see the examples below.

### Examples

Erase all audit rows about a user record (profile JSONB is embedded in the row snapshots):

```json
{
  "predicates": [
    { "field": "entityType", "value": "user" },
    { "field": "entityId", "value": "user-123" }
  ],
  "dryRun": true
}
```

Erase a user's conversation audit rows. The end-user id is stored in `newEntity` (CREATE rows) and `oldEntity` (DELETE rows), and composition is AND-only — so this takes two calls:

```json
{
  "predicates": [
    { "field": "entityType", "value": "conversation" },
    { "field": "newEntity", "path": "userId", "op": "eq", "value": "user@example.com" }
  ]
}
```

```json
{
  "predicates": [
    { "field": "entityType", "value": "conversation" },
    { "field": "oldEntity", "path": "userId", "op": "eq", "value": "user@example.com" }
  ]
}
```

Add `{ "field": "projectId", "value": "<id>" }` to scope an erasure to one project — the tombstone then carries that `projectId` and is visible in project-scoped audit views. Without it, the erasure is global and the tombstone's `projectId` is `null`.

### Response

`200 OK`

```json
{
  "deleted": 42,
  "dryRun": false
}
```

`deleted` is the number of rows removed (or counted, when `dryRun` is `true`). The endpoint is idempotent: replaying a completed erasure returns `{ "deleted": 0 }` and writes no second tombstone.

**Errors:** `400` Invalid body or predicate | `401` Unauthenticated | `403` Missing `audit:erasure` | `409` Match count exceeds the 50,000-row cap or drifted from `expectedCount` — nothing is deleted

### Erasure Tombstones

Every successful erasure (only when `deleted > 0`) writes one audit row in the same transaction:

- `action: "AUDIT_ERASURE"`, `entityType: "audit_log"`, `userId` = the ordering operator
- `oldEntity.predicates` — the predicate structure, with person-identifying values replaced by `[redacted:hmac:<12 hex>]` (HMAC keyed with `MASTER_ENCRYPTION_KEY`; falls back to `[redacted:sha256:...]` when no key is set). Structural fields (`entityType`, `action`, `createdAt`, `projectId`) stay plaintext
- `oldEntity.matchCount` — number of rows deleted
- `oldEntity.reason` — the supplied justification, if any

Verify an erasure happened for a given identifier by hashing it offline with the same scheme and comparing against the tombstone's redacted values.
