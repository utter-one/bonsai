
/**
 * Error thrown when an optimistic locking conflict occurs during entity updates or deletions
 */
export class OptimisticLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OptimisticLockError';
  }
}

/**
 * Error thrown when a requested entity is not found
 */
export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

/**
 * Error thrown when an operation is invalid or not allowed in the current state
 */
export class InvalidOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidOperationError';
  }
}

/**
 * Error thrown when a remote service or environment is unreachable or returns an unexpected response
 */
export class RemoteConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RemoteConnectionError';
  }
}

/**
 * Error thrown when access to a resource is denied
 */
export class AccessDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccessDeniedError';
  }
}

/**
 * Error thrown when authentication is required but not provided
 */
export class UnauthorizedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

/**
 * Error thrown when user lacks required permissions
 */
export class ForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenError';
  }
}

/**
 * Error thrown when something is not configured
 */
export class NotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotConfiguredError';
  }
}

/**
 * Error thrown when an operation is blocked because the project is archived
 */
export class ArchivedProjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArchivedProjectError';
  }
}

/**
 * Error thrown when user input is blocked by content moderation
 */
export class ContentModerationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContentModerationError';
  }
}

/**
 * Error thrown when a benchmark runner iteration fails
 */
export class BenchmarkExecutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BenchmarkExecutionError';
  }
}

/**
 * Error thrown when a rate limit has been exceeded
 */
export class TooManyRequestsError extends Error {
  /** Which limiter rejected the request — internal only, never serialized into the response body. */
  scope?: 'auth' | 'api' | 'mfa';
  /** When set, the error handler advertises it as the Retry-After header (seconds). Defaults to 60. */
  retryAfterSeconds?: number;

  constructor(message: string, scope?: 'auth' | 'api' | 'mfa', retryAfterSeconds?: number) {
    super(message);
    this.name = 'TooManyRequestsError';
    this.scope = scope;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * Error thrown when a user is banned and cannot perform the requested operation
 */
export class UserBannedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserBannedError';
  }
}

/**
 * P3-01 — thrown by `CircuitBreaker.beforeCall()` while the provider's breaker
 * is open. Internal by design: the failover wrappers (P3-03/P3-04) catch it and
 * move to the next chain member; on chain exhaustion it is replaced by the
 * original provider error. It must never reach the global error handler raw —
 * as a safety net the handler maps it to 502.
 */
export class CircuitOpenError extends Error {
  providerId: string;

  constructor(providerId: string) {
    super(`Circuit breaker for provider '${providerId}' is open — call skipped`);
    this.name = 'CircuitOpenError';
    this.providerId = providerId;
  }
}

/**
 * Error thrown when a conversation terminates (ends, is aborted, or fails) during automated test execution
 */
export class ConversationTerminatedError extends Error {
  /** The conversation event type that caused termination (e.g. 'conversation_end', 'conversation_aborted', 'conversation_failed') */
  readonly terminalEvent: string;

  constructor(terminalEvent: string) {
    super(`Conversation terminated with event: ${terminalEvent}`);
    this.name = 'ConversationTerminatedError';
    this.terminalEvent = terminalEvent;
  }
}

/**
 * Error thrown when a resource with the same unique identifier already exists
 */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

/**
 * Error thrown when an OAuth2 token refresh fails for an SMTP/IMAP provider
 */
export class OAuthTokenRefreshError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OAuthTokenRefreshError';
  }
}

/** A single field-level validation error detail, compatible with Zod issue format */
export type ValidationErrorDetail = {
  code: string;
  path: (string | number)[];
  message: string;
  origin?: string;
  minimum?: number;
  inclusive?: boolean;
};

/**
 * Error thrown when business-logic validation fails, returning structured field-level details
 * compatible with the Zod validation error format expected by clients
 */
export class ValidationError extends Error {
  details: ValidationErrorDetail[];

  constructor(message: string, details: ValidationErrorDetail[]) {
    super(message);
    this.name = 'ValidationError';
    this.details = details;
  }
}
