import { injectable } from 'tsyringe';
import { and, SQL, desc, sql } from 'drizzle-orm';
import { createHash, createHmac } from 'crypto';
import { buildTextSearchCondition } from '../utils/textSearch';
import { db } from '../db/index';
import { auditLogs } from '../db/schema';
import type { AuditLog } from '../types/models';
import { logger } from '../utils/logger';
import { buildFilterCondition, buildOrderBy } from '../utils/queryBuilder';
import { buildErasureCondition, ErasurePredicateError } from '../utils/erasureQueryBuilder';
import { countRows, normalizeListLimit } from '../utils/pagination';
import type { ListParams } from '../http/contracts/common';
import type { AuditErasureRequest, AuditErasureResponse, ErasureColumnPredicate, ErasureJsonbPredicate } from '../http/contracts/audit';
import { MAX_ERASURE_BATCH, MAX_ERASURE_PREDICATES } from '../http/contracts/audit';
import { generateId, ID_PREFIXES } from '../utils/idGenerator';
import { BaseService } from './BaseService';
import { PERMISSIONS } from '../permissions';
import type { RequestContext } from './RequestContext';
import { ConflictError, InvalidOperationError } from '../errors';

// Structural (non-PII) predicate fields — kept plaintext in erasure tombstones
const ERASURE_PLAINTEXT_FIELDS = new Set(['entityType', 'action', 'createdAt', 'projectId']);

export interface AuditLogInput {
  userId?: string;
  action: string;
  entityId: string;
  entityType: string;
  projectId?: string;
  oldEntity?: Record<string, any>;
  newEntity?: Record<string, any>;
}

/**
 * Service for managing audit logs of all entity changes in the system
 */
@injectable()
export class AuditService extends BaseService {
  /**
   * Log a change to an entity in the audit log
   * @param input - Audit log input containing userId, action, entityId, entityType, and entity snapshots
   * @returns The created audit log entry
   */
  async logChange(input: AuditLogInput): Promise<AuditLog> {
    logger.info({ action: input.action, entityType: input.entityType, entityId: input.entityId, userId: input.userId, }, 'Logging audit change');

    try {
      const auditLog = await db
        .insert(auditLogs)
        .values({
          id: generateId(ID_PREFIXES.AUDIT),
          userId: input.userId,
          action: input.action,
          entityId: input.entityId,
          entityType: input.entityType,
          projectId: input.projectId,
          oldEntity: input.oldEntity,
          newEntity: input.newEntity,
        })
        .returning();

      if (!auditLog.length) {
        logger.error(
          { action: input.action, entityType: input.entityType, entityId: input.entityId },
          'Audit log insert returned no rows'
        );
        throw new Error('Failed to create audit log: database returned no rows');
      }

      logger.debug(
        { auditLogId: auditLog[0].id },
        'Audit log created successfully'
      );

      return auditLog[0];
    } catch (error) {
      logger.error(
        {
          error,
          action: input.action,
          entityType: input.entityType,
          entityId: input.entityId,
        },
        'Failed to create audit log'
      );
      throw error;
    }
  }

  /**
   * Log a non-CRUD event against an entity (e.g. a provider connection test).
   * The event payload (a result summary, never secrets) is carried in `newEntity`.
   * @param entityType - The type of the entity (e.g., 'provider')
   * @param entityId - The unique identifier of the entity
   * @param action - The event action (e.g., 'CONNECTION_TEST')
   * @param result - The event payload carried in `newEntity`
   * @param userId - Optional ID of the user who triggered the event
   * @param projectId - Optional project ID scoping the event
   * @returns The created audit log entry
   */
  async logEvent(
    entityType: string,
    entityId: string,
    action: string,
    result: Record<string, any>,
    userId?: string,
    projectId?: string
  ): Promise<AuditLog> {
    return this.logChange({
      userId,
      action,
      entityType,
      entityId,
      newEntity: result,
      projectId,
    });
  }

  /**
   * Log entity creation
   * @param entityType - The type of entity being created (e.g., 'operator')
   * @param entityId - The unique identifier of the created entity
   * @param newEntity - The newly created entity data
   * @param userId - Optional ID of the user who created the entity
   * @param projectId - Optional project ID the entity belongs to (preferred over projectId extracted from entity snapshot)
   * @returns The created audit log entry
   */
  async logCreate<T extends object>(
    entityType: string,
    entityId: string,
    newEntity: T,
    userId?: string,
    projectId?: string
  ): Promise<AuditLog> {
    const entity = newEntity as Record<string, any>;
    return this.logChange({
      userId,
      action: 'CREATE',
      entityType,
      entityId,
      newEntity: entity,
      projectId: projectId ?? entity?.projectId,
    });
  }

  /**
   * Log entity update
   * @param entityType - The type of entity being updated (e.g., 'operator')
   * @param entityId - The unique identifier of the updated entity
   * @param oldEntity - The entity data before the update
   * @param newEntity - The entity data after the update
   * @param userId - Optional ID of the user who updated the entity
   * @param projectId - Optional project ID the entity belongs to (preferred over projectId extracted from entity snapshots)
   * @returns The created audit log entry
   */
  async logUpdate<T extends object>(
    entityType: string,
    entityId: string,
    oldEntity: T,
    newEntity: T,
    userId?: string,
    projectId?: string
  ): Promise<AuditLog> {
    const oldRec = oldEntity as Record<string, any>;
    const newRec = newEntity as Record<string, any>;
    return this.logChange({
      userId,
      action: 'UPDATE',
      entityType,
      entityId,
      oldEntity: oldRec,
      newEntity: newRec,
      projectId: projectId ?? newRec?.projectId ?? oldRec?.projectId,
    });
  }

  /**
   * Log entity deletion
   * @param entityType - The type of entity being deleted (e.g., 'operator')
   * @param entityId - The unique identifier of the deleted entity
   * @param oldEntity - The entity data before deletion
   * @param userId - Optional ID of the user who deleted the entity
   * @param projectId - Optional project ID the entity belongs to (preferred over projectId extracted from entity snapshot)
   * @returns The created audit log entry
   */
  async logDelete<T extends object>(
    entityType: string,
    entityId: string,
    oldEntity: T,
    userId?: string,
    projectId?: string
  ): Promise<AuditLog> {
    const oldRec = oldEntity as Record<string, any>;
    return this.logChange({
      userId,
      action: 'DELETE',
      entityType,
      entityId,
      oldEntity: oldRec,
      projectId: projectId ?? oldRec?.projectId,
    });
  }

  /**
   * Query audit logs for a specific entity
   * @param entityType - The type of entity to retrieve logs for (e.g., 'operator')
   * @param entityId - The unique identifier of the entity
   * @param projectId - Optional project ID to scope the query and avoid collisions from project import/export
   * @returns Array of audit logs for the specified entity, ordered by creation date descending
   */
  async getEntityAuditLogs(
    entityType: string,
    entityId: string,
    projectId?: string
  ): Promise<AuditLog[]> {
    logger.debug({ entityType, entityId, projectId }, 'Fetching audit logs for entity');

    try {
      const logs = await db.query.auditLogs.findMany({
        where: (auditLogs, { eq, and }) =>
          projectId
            ? and(
              eq(auditLogs.entityType, entityType),
              eq(auditLogs.entityId, entityId),
              eq(auditLogs.projectId, projectId)
            )
            : and(
              eq(auditLogs.entityType, entityType),
              eq(auditLogs.entityId, entityId)
            ),
        orderBy: (auditLogs, { desc }) => [desc(auditLogs.createdAt)],
      });

      return logs;
    } catch (error) {
      logger.error({ error, entityType, entityId, projectId }, 'Failed to fetch audit logs');
      throw error;
    }
  }

  /**
   * Query audit logs by user
   * @param userId - The unique identifier of the user
   * @param limit - Maximum number of logs to retrieve (default: 100)
   * @returns Array of audit logs for the specified user, ordered by creation date descending
   */
  async getUserAuditLogs(userId: string, limit = 100): Promise<AuditLog[]> {
    logger.debug({ userId, limit }, 'Fetching audit logs for user');

    try {
      const logs = await db.query.auditLogs.findMany({
        where: (auditLogs, { eq }) => eq(auditLogs.userId, userId),
        orderBy: (auditLogs, { desc }) => [desc(auditLogs.createdAt)],
        limit,
      });

      return logs;
    } catch (error) {
      logger.error({ error, userId }, 'Failed to fetch user audit logs');
      throw error;
    }
  }

  /**
   * Lists all audit logs with flexible filtering, sorting, and pagination
   * @param params - List parameters including filters, sorting, pagination, and text search
   * @returns Paginated array of audit logs matching the criteria
   */
  async listAuditLogs(params?: ListParams): Promise<{ items: AuditLog[]; total: number; offset: number; limit: number | null }> {
    logger.debug({ params }, 'Listing audit logs');

    try {
      const conditions: SQL[] = [];
      const offset = params?.offset ?? 0;
      const limit = normalizeListLimit(params?.limit);

      // Column map for filter and order by operations
      const columnMap = {
        id: auditLogs.id,
        userId: auditLogs.userId,
        action: auditLogs.action,
        entityId: auditLogs.entityId,
        entityType: auditLogs.entityType,
        projectId: auditLogs.projectId,
        createdAt: auditLogs.createdAt,
      };

      // Apply filters
      if (params?.filters) {
        for (const [field, filter] of Object.entries(params.filters)) {
          const condition = buildFilterCondition(field, filter, columnMap, logger);
          if (condition) {
            conditions.push(condition);
          }
        }
      }

      // Apply text search (searches action, entityType, entityId, userId by ilike)
      if (params?.textSearch) {
        const searchCondition = buildTextSearchCondition(params.textSearch, [auditLogs.action, auditLogs.entityType, auditLogs.entityId, auditLogs.userId]);
        if (searchCondition) conditions.push(searchCondition);
      }

      // Build order by clause
      const orderByClause = buildOrderBy(params?.orderBy, columnMap);
      const whereCondition = conditions.length > 0 ? and(...conditions) : undefined;

      const total = await countRows(auditLogs, whereCondition);

      // Get paginated results
      const logsList = await db.query.auditLogs.findMany({
        where: whereCondition,
        orderBy: orderByClause.length > 0 ? orderByClause : [desc(auditLogs.createdAt)],
        limit,
        offset,
      });

      return {
        items: logsList,
        total,
        offset,
        limit,
      };
    } catch (error) {
      logger.error({ error, params }, 'Failed to list audit logs');
      throw error;
    }
  }

  /**
   * Erases audit log rows matching all predicates (AND), writing a value-hashed
   * tombstone in the same transaction when anything was deleted. Idempotent.
   *
   * @param options - Erasure predicates plus dryRun/expectedCount/reason controls
   * @param context - Request context of the authenticated operator (required)
   * @returns Number of rows deleted (or counted when dryRun) and the dryRun flag
   */
  async erasureAuditLogs(
    options: AuditErasureRequest,
    context: RequestContext
  ): Promise<AuditErasureResponse> {
    this.requirePermission(context, PERMISSIONS.AUDIT_ERASURE);

    const predicates = options.predicates;
    if (!predicates || predicates.length === 0) {
      throw new InvalidOperationError('Erasure requires at least one predicate');
    }
    if (predicates.length > MAX_ERASURE_PREDICATES) {
      throw new InvalidOperationError(`Erasure accepts at most ${MAX_ERASURE_PREDICATES} predicates`);
    }
    if (!predicates.some((p) => !('path' in p))) {
      throw new InvalidOperationError('At least one predicate must target a typed column (entityType/entityId/userId/projectId/action/createdAt)');
    }

    const typedColumns = {
      entityType: auditLogs.entityType,
      entityId: auditLogs.entityId,
      userId: auditLogs.userId,
      projectId: auditLogs.projectId,
      action: auditLogs.action,
      createdAt: auditLogs.createdAt,
    };
    const jsonbColumns = {
      oldEntity: auditLogs.oldEntity,
      newEntity: auditLogs.newEntity,
    };

    let where: SQL;
    try {
      where = buildErasureCondition(predicates, typedColumns, jsonbColumns);
    } catch (error) {
      if (error instanceof ErasurePredicateError) {
        throw new InvalidOperationError(error.message);
      }
      throw error;
    }

    if (options.dryRun) {
      const count = await countRows(auditLogs, where);
      logger.info({ matchCount: count, operatorId: context.operatorId }, 'Audit log erasure dry run');
      return { deleted: count, dryRun: true };
    }

    // Cap and CAS checks run inside the transaction: audit inserts are
    // fire-and-forget, so an outside count could be stale by DELETE time.
    const deleted = await db.transaction(async (tx) => {
      const [countResult] = await tx.select({ count: sql<number>`count(*)::int` }).from(auditLogs).where(where);
      const liveCount = countResult?.count ?? 0;

      if (liveCount > MAX_ERASURE_BATCH) {
        throw new ConflictError(`Erasure matches ${liveCount} rows, exceeding the maximum of ${MAX_ERASURE_BATCH}. Narrow the predicate (add projectId or a createdAt bound)`);
      }

      if (options.expectedCount !== undefined && liveCount !== options.expectedCount) {
        throw new ConflictError(`Erasure aborted: expected ${options.expectedCount} matching rows but found ${liveCount}. Re-run with dryRun to review the current match set`);
      }

      if (liveCount === 0) {
        return 0;
      }

      const deletedRows = await tx.delete(auditLogs).where(where).returning({ id: auditLogs.id });

      if (deletedRows.length > 0) {
        const tombstoneId = generateId(ID_PREFIXES.AUDIT);
        // Project-scoped erasures stamp the tombstone so project audit views surface it; global erasures stay NULL
        const tombstoneProjectId =
          predicates.find((p): p is ErasureColumnPredicate => !('path' in p) && p.field === 'projectId')?.value ?? null;
        await tx.insert(auditLogs).values({
          id: tombstoneId,
          userId: context.operatorId,
          action: 'AUDIT_ERASURE',
          entityType: 'audit_log',
          entityId: tombstoneId,
          projectId: tombstoneProjectId,
          oldEntity: {
            predicates: predicates.map((p) => this.redactPredicate(p)),
            matchCount: deletedRows.length,
            reason: options.reason ?? null,
          },
          newEntity: null,
        });
      }

      return deletedRows.length;
    });

    logger.info({ deleted, operatorId: context.operatorId }, 'Audit log erasure completed');
    return { deleted, dryRun: false };
  }

  /**
   * Redacts a predicate for the tombstone: structural fields (ERASURE_PLAINTEXT_FIELDS)
   * stay plaintext; person-identifying values are hashed so the tombstone proves what
   * was erased without re-inserting it. Verify by hashing the identifier offline.
   */
  private redactPredicate(predicate: ErasureColumnPredicate | ErasureJsonbPredicate): Record<string, unknown> {
    if ('path' in predicate) {
      return {
        field: predicate.field,
        path: predicate.path,
        op: predicate.op,
        value: this.hashErasureValue(predicate.value),
      };
    }

    if (ERASURE_PLAINTEXT_FIELDS.has(predicate.field)) {
      return { field: predicate.field, ...(('op' in predicate) ? { op: predicate.op } : {}), value: predicate.value };
    }

    return { field: predicate.field, value: this.hashErasureValue(predicate.value) };
  }

  /**
   * Truncated (12 hex) HMAC with MASTER_ENCRYPTION_KEY when set, plain sha256 otherwise.
   */
  private hashErasureValue(value: string): string {
    const key = process.env.MASTER_ENCRYPTION_KEY;
    const digest = key
      ? createHmac('sha256', key).update(value).digest('hex')
      : createHash('sha256').update(value).digest('hex');
    if (!key && !AuditService.hashWarned) {
      AuditService.hashWarned = true;
      logger.warn('MASTER_ENCRYPTION_KEY not set — erasure tombstone values hashed with plain sha256 (dictionary-attackable for low-entropy values)');
    }
    return `[redacted:${key ? 'hmac' : 'sha256'}:${digest.slice(0, 12)}]`;
  }

  private static hashWarned = false;
}
