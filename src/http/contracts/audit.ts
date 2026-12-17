import { z } from 'zod';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { listParamsSchema, listResponseLimitSchema } from './common';
import type { ListParams } from './common';

extendZodWithOpenApi(z);

export { listParamsSchema, type ListParams };

/**
 * Schema for audit log response
 * Includes all fields from the database schema
 */
export const auditLogResponseSchema = z.object({
  id: z.string().describe('Unique identifier for the audit log entry'),
  userId: z.string().nullable().describe('ID of the operator user who performed the action'),
  action: z.string().describe('Action performed (CREATE, UPDATE, DELETE)'),
  entityId: z.string().describe('ID of the entity that was modified'),
  entityType: z.string().describe('Type of the entity (e.g., "operator", "agent", "classifier")'),
  projectId: z.string().nullable().describe('ID of the project associated with the entity'),
  oldEntity: z.record(z.string(), z.unknown()).nullable().describe('Entity state before the change'),
  newEntity: z.record(z.string(), z.unknown()).nullable().describe('Entity state after the change'),
  createdAt: z.coerce.date().describe('Timestamp when the audit log was created'),
});

/**
 * Schema for paginated list of audit logs
 * Includes pagination metadata: items, total count, offset, and limit
 * 
 * Query parameters:
 * - offset: Starting index for pagination (default: 0)
 * - limit: Maximum number of items to return (optional)
 * - textSearch: Search query for action field
 * - orderBy: Field(s) to sort by, use '-' prefix for descending (e.g., '-createdAt')
 * - filters: Dynamic filters such as:
 *   - entityType: Filter by entity type (e.g., 'operator', 'agent')
 *   - action: Filter by action type (e.g., 'CREATE', 'UPDATE', 'DELETE')
 *   - userId: Filter by operator user ID
 *   - entityId: Filter by entity ID
 *   - createdAt: Filter by creation date with operators (e.g., {op: 'gte', value: '2024-01-01'})
 */
export const auditLogListResponseSchema = z.object({
  items: z.array(auditLogResponseSchema).describe('Array of audit logs in the current page'),
  total: z.number().int().min(0).describe('Total number of audit logs matching the query'),
  offset: z.number().int().min(0).describe('Starting index of the current page'),
  limit: listResponseLimitSchema,
});

/** Response for a single audit log */
export type AuditLogResponse = z.infer<typeof auditLogResponseSchema>;

/** Response for paginated list of audit logs with metadata */
export type AuditLogListResponse = z.infer<typeof auditLogListResponseSchema>;

// ─── Audit Log Erasure ─────────────────────────────────────────────────────────

/** Predicate matching an audit_logs typed column by exact value (createdAt supports range ops) */
const erasureColumnPredicateSchema = z.union([
  z.object({
    field: z.literal('entityType').describe('Match the entity_type column exactly'),
    value: z.string().min(1).describe('Exact entity type value (e.g. "user", "conversation")'),
  }),
  z.object({
    field: z.literal('entityId').describe('Match the entity_id column exactly'),
    value: z.string().min(1).describe('Exact entity ID of the erased subject'),
  }),
  z.object({
    field: z.literal('userId').describe('Match the user_id column (the OPERATOR who performed the action) exactly'),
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
    field: z.literal('createdAt').describe('Bound the created_at column'),
    op: z.enum(['eq', 'gt', 'gte', 'lt', 'lte']).describe('Comparison operator against the timestamp'),
    value: z.string().describe('ISO 8601 timestamp'),
  }),
]).openapi('ErasureColumnPredicate').describe('Exact-match (or timestamp range) predicate on a typed audit_logs column');

/** Predicate matching a dotted path inside the oldEntity/newEntity JSONB snapshots */
const erasureJsonbPredicateSchema = z.object({
  field: z.enum(['oldEntity', 'newEntity']).describe('Which JSONB snapshot column to inspect'),
  path: z.string()
    .regex(/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+){0,2}$/)
    .describe('Dotted property path into the JSONB snapshot (max 3 identifier segments, e.g. "profile.email")'),
  op: z.enum(['eq', 'like']).describe('Comparison on the extracted text value: eq (exact), like (SQL LIKE — client must include % wildcards)'),
  value: z.string().describe('String value to compare against (JSONB values are compared as extracted text)'),
}).openapi('ErasureJsonbPredicate').describe('Predicate matching a nested property inside oldEntity/newEntity');

/** Maximum number of predicates per erasure request */
export const MAX_ERASURE_PREDICATES = 10;

/** Hard cap on rows a single erasure may delete (narrow the predicate beyond it) */
export const MAX_ERASURE_BATCH = 50000;

/** Request body for the audit-log erasure endpoint */
export const auditErasureRequestSchema = z.object({
  predicates: z.array(z.union([erasureColumnPredicateSchema, erasureJsonbPredicateSchema]))
    .min(1)
    .max(MAX_ERASURE_PREDICATES)
    .describe('Non-empty AND-combined list of erasure predicates. At least one must target a typed column (entityType/entityId/userId/projectId/action/createdAt); JSONB-only predicates are rejected'),
  dryRun: z.boolean().default(false)
    .describe('When true, counts matching rows without deleting or writing a tombstone'),
  expectedCount: z.number().int().min(0).optional()
    .describe('Optional optimistic guard: if the live match count differs (non-dry-run), the erasure aborts with 409 and deletes nothing'),
  reason: z.string().min(3).max(500).optional()
    .describe('Human-readable justification recorded in the audit tombstone. Must not contain user identifiers or other PII — it is stored as plaintext'),
}).strict()
  .superRefine((value, ctx) => {
    const hasTypedAnchor = value.predicates.some((p) => !('path' in p));
    if (!hasTypedAnchor) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'At least one predicate must target a typed column (entityType/entityId/userId/projectId/action/createdAt); JSONB-only predicates are not allowed',
      });
    }
  })
  .openapi('AuditErasureRequest')
  .describe('Body for DELETE /api/audit-logs — erases audit rows matching all predicates (AND)');

/** Response for the audit-log erasure endpoint */
export const auditErasureResponseSchema = z.object({
  deleted: z.number().int().min(0)
    .describe('Number of audit log rows deleted (or counted, when dryRun is true)'),
  dryRun: z.boolean()
    .describe('Whether this was a dry run (count only, nothing deleted)'),
}).openapi('AuditErasureResponse');

export type ErasureColumnPredicate = z.infer<typeof erasureColumnPredicateSchema>;
export type ErasureJsonbPredicate = z.infer<typeof erasureJsonbPredicateSchema>;
export type ErasurePredicate = ErasureColumnPredicate | ErasureJsonbPredicate;
export type AuditErasureRequest = z.infer<typeof auditErasureRequestSchema>;
export type AuditErasureResponse = z.infer<typeof auditErasureResponseSchema>;
