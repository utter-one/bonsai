import { inject, singleton } from 'tsyringe';
import type { Request, Response, Router } from 'express';
import type { RouteConfig } from '@asteasolutions/zod-to-openapi';
import { AuthService } from '../../services/AuthService';
import {
  loginSchema,
  refreshTokenSchema,
  loginResponseSchema,
  refreshTokenResponseSchema,
  mfaVerifyRequestSchema,
  mfaSetupRequestSchema,
  mfaSetupResponseSchema,
  mfaConfirmRequestSchema,
  mfaConfirmResponseSchema,
  mfaDisableRequestSchema,
} from '../contracts/auth';
import { asyncHandler } from '../../utils/asyncHandler';
import { createAuthRateLimiter, createMfaVerifyRateLimiters } from '../middleware/rateLimiter';
import logger from '../../utils/logger';

/**
 * Controller for authentication endpoints
 */
@singleton()
export class AuthController {
  constructor(@inject(AuthService) private readonly authService: AuthService) {}

  /**
   * Get OpenAPI path definitions for this controller
   */
  static getOpenAPIPaths(): RouteConfig[] {
    return [
      {
        method: 'post',
        path: '/api/auth/login',
        tags: ['Authentication'],
        summary: 'Login with credentials',
        description:
          'Authenticate an operator user with email/ID and password. Returns access and refresh tokens, or — when the operator has 2FA enabled — an MFA challenge (requiresMfa: true with a 300 s mfaToken to exchange at POST /api/auth/mfa/verify).',
        request: {
          body: {
            content: {
              'application/json': {
                schema: loginSchema,
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Authentication successful, or MFA challenge when 2FA is enabled',
            content: {
              'application/json': {
                schema: loginResponseSchema,
              },
            },
          },
          401: { description: 'Invalid credentials' },
          429: { description: 'Too many login attempts, please try again later' },
        },
      },
      {
        method: 'post',
        path: '/api/auth/refresh',
        tags: ['Authentication'],
        summary: 'Refresh access token',
        description:
          'Get a new access token using a valid refresh token. Rejected when the session was revoked (credential version bumped by a 2FA reset/disable or password change).',
        request: {
          body: {
            content: {
              'application/json': {
                schema: refreshTokenSchema,
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Token refreshed successfully',
            content: {
              'application/json': {
                schema: refreshTokenResponseSchema,
              },
            },
          },
          401: { description: 'Invalid, expired, or revoked refresh token' },
          429: { description: 'Too many requests, please slow down' },
        },
      },
      {
        method: 'post',
        path: '/api/auth/mfa/verify',
        tags: ['Authentication'],
        summary: 'Verify MFA code (second login step)',
        description:
          'Exchange the short-lived mfaToken from the login challenge plus a 6-digit TOTP code or an unused recovery code for the full session. Rate limited per IP and per operator (default 5 per 15 minutes).',
        request: {
          body: {
            content: {
              'application/json': {
                schema: mfaVerifyRequestSchema,
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Verification successful — full login response',
            content: {
              'application/json': {
                schema: loginResponseSchema,
              },
            },
          },
          400: { description: 'Missing mfaToken or code' },
          401: { description: 'Invalid or expired MFA token, or invalid code (too many failed codes forces a re-login)' },
          429: { description: 'Too many MFA verification attempts' },
        },
      },
      {
        method: 'post',
        path: '/api/auth/mfa/setup',
        tags: ['Authentication'],
        summary: 'Start two-factor authentication setup',
        description:
          'Generate a TOTP secret for the authenticated operator. Requires the current password for re-authentication. Returns the otpauth URI, the base32 secret, and a QR data URL — the secret is encrypted at rest and the pending setup must be confirmed via /api/auth/mfa/confirm. Fails with 503 when MASTER_ENCRYPTION_KEY is not configured.',
        security: [{ bearerAuth: [] }],
        request: {
          body: {
            content: {
              'application/json': {
                schema: mfaSetupRequestSchema,
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Setup started — provision the authenticator app and confirm',
            content: {
              'application/json': {
                schema: mfaSetupResponseSchema,
              },
            },
          },
          401: { description: 'Not authenticated or invalid password' },
          409: { description: 'Two-factor authentication is already enabled' },
          503: { description: 'MASTER_ENCRYPTION_KEY is not configured — 2FA unavailable' },
        },
      },
      {
        method: 'post',
        path: '/api/auth/mfa/confirm',
        tags: ['Authentication'],
        summary: 'Confirm two-factor authentication setup',
        description:
          'Verify the first TOTP code against the pending secret, enable 2FA, and return ten single-use recovery codes (shown exactly once, stored bcrypt-hashed).',
        security: [{ bearerAuth: [] }],
        request: {
          body: {
            content: {
              'application/json': {
                schema: mfaConfirmRequestSchema,
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Two-factor authentication enabled — store these recovery codes safely',
            content: {
              'application/json': {
                schema: mfaConfirmResponseSchema,
              },
            },
          },
          400: { description: 'Missing code' },
          401: { description: 'Not authenticated or invalid TOTP code' },
          409: { description: 'No pending MFA setup' },
        },
      },
      {
        method: 'post',
        path: '/api/auth/mfa/disable',
        tags: ['Authentication'],
        summary: 'Disable two-factor authentication',
        description:
          'Disable 2FA for the authenticated operator. Requires either the current password or a valid TOTP/recovery code. Outstanding refresh tokens are invalidated (credential version bump).',
        security: [{ bearerAuth: [] }],
        request: {
          body: {
            content: {
              'application/json': {
                schema: mfaDisableRequestSchema,
              },
            },
          },
        },
        responses: {
          200: { description: 'Two-factor authentication disabled' },
          400: { description: 'Neither password nor code provided' },
          401: { description: 'Not authenticated or invalid credentials' },
          409: { description: 'Two-factor authentication is not enabled' },
        },
      },
    ];
  }

  /**
   * Register all routes for this controller
   */
  registerRoutes(router: Router): void {
    const authRateLimiter = createAuthRateLimiter();
    const mfaRateLimiters = createMfaVerifyRateLimiters();
    router.post('/api/auth/login', authRateLimiter, asyncHandler(this.login.bind(this)));
    router.post('/api/auth/refresh', authRateLimiter, asyncHandler(this.refresh.bind(this)));
    router.post('/api/auth/mfa/verify', ...mfaRateLimiters, asyncHandler(this.verifyMfa.bind(this)));
    router.post('/api/auth/mfa/setup', asyncHandler(this.startMfaSetup.bind(this)));
    router.post('/api/auth/mfa/confirm', asyncHandler(this.confirmMfaSetup.bind(this)));
    router.post('/api/auth/mfa/disable', asyncHandler(this.disableMfa.bind(this)));
  }

  /**
   * POST /api/auth/login
   * Authenticate with email and password
   */
  private async login(req: Request, res: Response): Promise<void> {
    const body = loginSchema.parse(req.body);
    logger.info(`Login attempt for user ID: ${body.id}, auth service: ${this.authService ? 'available' : 'not available'}`);
    const result = await this.authService.login(body.id, body.password);
    res.status(200).json(result);
  }

  /**
   * POST /api/auth/refresh
   * Refresh access token using refresh token
   */
  private async refresh(req: Request, res: Response): Promise<void> {
    const body = refreshTokenSchema.parse(req.body);
    const result = await this.authService.refresh(body.refreshToken);
    res.status(200).json(result);
  }

  /**
   * POST /api/auth/mfa/verify
   * Second step of a 2FA login: TOTP or recovery code + mfaToken -> full session
   */
  private async verifyMfa(req: Request, res: Response): Promise<void> {
    const body = mfaVerifyRequestSchema.parse(req.body);
    const result = await this.authService.verifyMfa(body.mfaToken, body.code);
    res.status(200).json(result);
  }

  /**
   * POST /api/auth/mfa/setup
   * Generate a TOTP secret (requires current password re-auth)
   */
  private async startMfaSetup(req: Request, res: Response): Promise<void> {
    const body = mfaSetupRequestSchema.parse(req.body);
    const result = await this.authService.startMfaSetup(req.context, body.password);
    res.status(200).json(result);
  }

  /**
   * POST /api/auth/mfa/confirm
   * Confirm setup with the first valid TOTP code; returns recovery codes once
   */
  private async confirmMfaSetup(req: Request, res: Response): Promise<void> {
    const body = mfaConfirmRequestSchema.parse(req.body);
    const result = await this.authService.confirmMfaSetup(req.context, body.code);
    res.status(200).json(result);
  }

  /**
   * POST /api/auth/mfa/disable
   * Disable 2FA with password or valid TOTP/recovery code
   */
  private async disableMfa(req: Request, res: Response): Promise<void> {
    const body = mfaDisableRequestSchema.parse(req.body);
    const result = await this.authService.disableMfa(req.context, { password: body.password, code: body.code });
    res.status(200).json(result);
  }
}
