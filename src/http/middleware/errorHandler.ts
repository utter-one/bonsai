import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { OptimisticLockError, NotFoundError, InvalidOperationError, RemoteConnectionError, AccessDeniedError, UnauthorizedError, ForbiddenError, ArchivedProjectError, TooManyRequestsError, ConflictError, ValidationError, OAuthTokenRefreshError, CircuitOpenError, NotConfiguredError } from '../../errors';
import logger from '../../utils/logger';

/**
 * Global error handling middleware
 */
export function errorHandler(err: any, req: Request, res: Response, next: NextFunction): void {
  if (err instanceof z.ZodError) {
    logger.error({ validationProblems: err.issues }, 'Validation error');
    res.status(400).json({ error: 'Validation failed', details: err.issues });
    return;
  }

  if (err instanceof ValidationError) {
    res.status(400).json({ error: err.message, details: err.details });
    return;
  }

  if (err instanceof TooManyRequestsError) {
    if (!res.getHeader('Retry-After')) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds ?? 60));
    }
    res.status(429).json({ error: err.message });
    return;
  }

  if (err instanceof UnauthorizedError) {
    res.status(401).json({ error: err.message });
    return;
  }

  if (err instanceof ForbiddenError) {
    res.status(403).json({ error: err.message });
    return;
  }

  if (err instanceof ConflictError) {
    res.status(409).json({ error: err.message });
    return;
  }

  if (err instanceof OptimisticLockError) {
    res.status(409).json({ error: err.message });
    return;
  }

  if (err instanceof ArchivedProjectError) {
    res.status(409).json({ error: err.message });
    return;
  }

  if (err instanceof NotFoundError) {
    res.status(404).json({ error: err.message });
    return;
  }

  if (err instanceof InvalidOperationError) {
    res.status(400).json({ error: err.message });
    return;
  }

  if (err instanceof RemoteConnectionError) {
    res.status(502).json({ error: err.message });
    return;
  }

  // Required-but-missing server configuration (e.g. MASTER_ENCRYPTION_KEY for MFA) — 503
  if (err instanceof NotConfiguredError) {
    res.status(503).json({ error: err.message });
    return;
  }

  // Safety net only — failover wrappers (P3-03/P3-04) catch CircuitOpenError
  // before it can reach the handler; raw escape means a missing wrapper.
  if (err instanceof CircuitOpenError) {
    logger.error({ providerId: err.providerId }, 'CircuitOpenError escaped the failover wrapper — check P3-03/P3-04 wiring');
    res.status(502).json({ error: err.message });
    return;
  }

  if (err instanceof OAuthTokenRefreshError) {
    res.status(502).json({ error: err.message });
    return;
  }

  if (err instanceof AccessDeniedError) {
    res.status(403).json({ error: err.message });
    return;
  }

  if (err.status) {
    res.status(err.status).json({ error: err.message, details: err.details });
    return;
  }

  logger.error({ error: err, requestId: req.id, method: req.method, url: req.url, stack: err.stack, message: err.message }, 'Unhandled error');
  res.status(500).json({ error: 'Internal server error' });
}
