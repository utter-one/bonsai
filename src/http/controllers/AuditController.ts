import { inject, singleton } from 'tsyringe';
import type { Request, Response, NextFunction, Router } from 'express';
import type { RouteConfig } from '@asteasolutions/zod-to-openapi';
import { PERMISSIONS } from '../../permissions';
import { AuditService } from '../../services/AuditService';
import { auditLogResponseSchema, auditLogListResponseSchema, auditErasureRequestSchema, auditErasureResponseSchema } from '../contracts/audit';
import { listParamsSchema } from '../contracts/common';
import { checkPermissions } from '../../utils/permissions';
import { asyncHandler } from '../../utils/asyncHandler';

/**
 * Controller for audit log management with explicit routing
 */
@singleton()
export class AuditController {
  constructor(@inject(AuditService) private readonly auditService: AuditService) {}

  /**
   * Get OpenAPI path definitions for this controller
   */
  static getOpenAPIPaths(): RouteConfig[] {
    return [
      {
        method: 'get',
        path: '/api/audit-logs',
        tags: ['Audit Logs'],
        summary: 'List audit logs',
        description: 'Retrieves a paginated list of audit logs with optional filtering by entity type, action, user, or date range. Use filters for precise queries: entityType, action (CREATE/UPDATE/DELETE), userId, entityId, or date ranges with operators (gte, lte, between).',
        request: {
          query: listParamsSchema,
        },
        responses: {
          200: {
            description: 'List of audit logs retrieved successfully',
            content: {
              'application/json': {
                schema: auditLogListResponseSchema,
              },
            },
          },
          400: { description: 'Invalid query parameters' },
          403: { description: 'Insufficient permissions' },
        },
      },
      {
        method: 'delete',
        path: '/api/audit-logs',
        tags: ['Audit Logs'],
        summary: 'Erase audit logs matching predicates',
        description: 'Erases audit log rows matching ALL predicates (AND-combined), for GDPR-style erasure of user data from the audit trail. At least one predicate must target a typed column. Use dryRun to preview the match count, and expectedCount (from a dry run) to abort on drift. Each successful erasure writes a tombstone row (action AUDIT_ERASURE) with hashed predicate values. Requires the audit:erasure permission (super_admin only). Note: audit_logs.userId records the OPERATOR who acted — matching it deletes attribution evidence, not end-user data.',
        request: {
          body: {
            content: {
              'application/json': {
                schema: auditErasureRequestSchema,
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Erasure completed (or previewed when dryRun is true)',
            content: {
              'application/json': {
                schema: auditErasureResponseSchema,
              },
            },
          },
          400: { description: 'Invalid request body or predicate' },
          401: { description: 'Authentication required' },
          403: { description: 'Insufficient permissions' },
          409: { description: 'Match count exceeds the batch cap or drifted from expectedCount — nothing deleted' },
        },
      },
    ];
  }

  /**
   * Register all routes for this controller
   */
  registerRoutes(router: Router): void {
    router.get('/api/audit-logs', asyncHandler(this.listAuditLogs.bind(this)));
    router.delete('/api/audit-logs', asyncHandler(this.eraseAuditLogs.bind(this)));
  }

  /**
   * GET /api/audit-logs
   * List all audit logs with optional filters
   */
  private async listAuditLogs(req: Request, res: Response): Promise<void> {
    checkPermissions(req, [PERMISSIONS.AUDIT_READ]);
    const query = listParamsSchema.parse(req.query);
    const auditLogs = await this.auditService.listAuditLogs(query);
    res.status(200).json(auditLogs);
  }

  /**
   * DELETE /api/audit-logs
   * Erase audit log rows matching all predicates (AND), with dry-run preview support
   */
  private async eraseAuditLogs(req: Request, res: Response): Promise<void> {
    checkPermissions(req, [PERMISSIONS.AUDIT_ERASURE]);
    const body = auditErasureRequestSchema.parse(req.body);
    const result = await this.auditService.erasureAuditLogs(body, req.context);
    res.status(200).json(result);
  }
}
