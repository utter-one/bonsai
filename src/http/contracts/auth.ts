import { z } from 'zod';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';

extendZodWithOpenApi(z);

/**
 * Schema for login request
 * Required fields: id (email/username), password
 */
export const loginSchema = z.object({
  id: z.string().min(1).describe('Operator user ID or email'),
  password: z.string().min(1).describe('Operator user password'),
});

/**
 * Schema for refresh token request
 * Required fields: refreshToken
 */
export const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1).describe('Valid refresh token'),
});

/**
 * Schema for login response
 * Flat shape (no discriminated union) so the codegen'd console client renders usable types.
 * When 2FA is enabled for the operator, the response is an MFA challenge:
 * `requiresMfa: true` with `mfaToken` + short `expiresIn` (300 s) and no token fields.
 * Otherwise it is the full session (same fields as before, plus `requiresMfa: false`).
 */
export const loginResponseSchema = z.object({
  requiresMfa: z.boolean().describe('True when the operator has 2FA enabled and a TOTP/recovery-code verification step is required (POST /api/auth/mfa/verify)'),
  mfaToken: z.string().optional().describe('Short-lived (300 s) JWT required as the sole proof of a passed password step for POST /api/auth/mfa/verify. Only present when requiresMfa is true.'),
  accessToken: z.string().optional().describe('JWT access token (absent while MFA verification is pending)'),
  refreshToken: z.string().optional().describe('JWT refresh token (absent while MFA verification is pending)'),
  expiresIn: z.number().int().positive().describe('Access token expiry in seconds — or mfaToken expiry (300 s) in the MFA challenge response'),
  operatorId: z.string().optional().describe('Operator user ID'),
  displayName: z.string().optional().describe('Operator display name'),
  roles: z.array(z.string()).optional().describe('Array of role identifiers'),
  permissions: z.array(z.string()).optional().describe('Effective permissions derived from assigned roles (deduplicated union)'),
});

/**
 * Schema for refresh token response
 * Includes new access token, expiry, and up-to-date roles and permissions
 * (roles and permissions may change between refreshes if updated server-side)
 */
export const refreshTokenResponseSchema = z.object({
  accessToken: z.string().describe('New JWT access token (expires in 15 minutes)'),
  expiresIn: z.number().int().positive().describe('Access token expiry time in seconds'),
  roles: z.array(z.string()).describe('Up-to-date array of role identifiers (re-fetched from database)'),
  permissions: z.array(z.string()).describe('Up-to-date effective permissions derived from current roles (deduplicated union)'),
});

/**
 * Schema for the MFA verify request (second step of a 2FA login)
 * mfaToken comes from the login MFA-challenge response; code is a 6-digit TOTP or a recovery code.
 */
export const mfaVerifyRequestSchema = z.object({
  mfaToken: z.string().min(1).describe('Short-lived JWT from the login MFA challenge (type: mfa)'),
  code: z.string().min(1).describe('6-digit TOTP code, or a single-use recovery code'),
});

/**
 * Schema for starting MFA setup — requires the current password for re-authentication
 * (defends against a stolen access token silently enabling 2FA and locking the operator out)
 */
export const mfaSetupRequestSchema = z.object({
  password: z.string().min(1).describe('Current operator password (re-verified before a TOTP secret is generated)'),
});

/**
 * Schema for the MFA setup response — the plaintext secret and QR are shown once
 */
export const mfaSetupResponseSchema = z.object({
  otpauthUrl: z.string().describe('otpauth:// TOTP URI for provisioning the authenticator app'),
  secret: z.string().describe('Base32 TOTP secret for manual entry (encrypted at rest server-side)'),
  qrDataUrl: z.string().describe('PNG QR code of the otpauth URI as a data: URL'),
});

/**
 * Schema for confirming MFA setup with the first valid TOTP code
 */
export const mfaConfirmRequestSchema = z.object({
  code: z.string().min(1).describe('6-digit TOTP code from the authenticator app'),
});

/**
 * Schema for the MFA confirm response — recovery codes are returned exactly once
 */
export const mfaConfirmResponseSchema = z.object({
  recoveryCodes: z.array(z.string()).describe('Ten single-use recovery codes — shown only once, store them safely'),
});

/**
 * Schema for disabling MFA — requires either the current password or a valid TOTP/recovery code
 */
export const mfaDisableRequestSchema = z
  .object({
    password: z.string().min(1).optional().describe('Current operator password'),
    code: z.string().min(1).optional().describe('6-digit TOTP code or an unused recovery code'),
  })
  .superRefine((data, ctx) => {
    if (!data.password && !data.code) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['password'], message: 'Either password or a valid TOTP/recovery code is required to disable 2FA' });
    }
  });

/** Request body for login */
export type LoginRequest = z.infer<typeof loginSchema>;

/** Request body for token refresh */
export type RefreshTokenRequest = z.infer<typeof refreshTokenSchema>;

/** Response for successful login */
export type LoginResponse = z.infer<typeof loginResponseSchema>;

/** Response for successful token refresh */
export type RefreshTokenResponse = z.infer<typeof refreshTokenResponseSchema>;

/** Request body for MFA verify */
export type MfaVerifyRequest = z.infer<typeof mfaVerifyRequestSchema>;

/** Request body for MFA setup */
export type MfaSetupRequest = z.infer<typeof mfaSetupRequestSchema>;

/** Response for MFA setup */
export type MfaSetupResponse = z.infer<typeof mfaSetupResponseSchema>;

/** Request body for MFA confirm */
export type MfaConfirmRequest = z.infer<typeof mfaConfirmRequestSchema>;

/** Response for MFA confirm */
export type MfaConfirmResponse = z.infer<typeof mfaConfirmResponseSchema>;

/** Request body for MFA disable */
export type MfaDisableRequest = z.infer<typeof mfaDisableRequestSchema>;
