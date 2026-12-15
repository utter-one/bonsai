import { inject, injectable } from 'tsyringe';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'crypto';
import { eq } from 'drizzle-orm';
import { generate, generateSecret, generateURI, verify } from 'otplib';
import QRCode from 'qrcode';
import { db } from '../db/index';
import { operators } from '../db/schema';
import type { JWTPayload } from '../http/middleware/auth';
import {
  UnauthorizedError,
  InvalidOperationError,
  ConflictError,
  NotConfiguredError,
  ValidationError,
} from '../errors';
import { logger } from '../utils/logger';
import { getPermissionsForRoles } from '../permissions';
import { decryptSecret, encryptSecret, parseMasterKey } from '../utils/crypto';
import { AuditService } from './AuditService';
import type { RequestContext } from './RequestContext';

/** Access token expiry time (18 hours) */
const ACCESS_TOKEN_EXPIRY = '18h';

/** Refresh token expiry time (14 days) */
const REFRESH_TOKEN_EXPIRY = '14d';

/** MFA challenge token expiry (5 minutes) */
const MFA_TOKEN_EXPIRY = '5m';

/** Salt rounds for bcrypt password hashing */
const BCRYPT_SALT_ROUNDS = 10;

/** TOTP time tolerance in seconds (otplib window=1 → ±30 s) */
const MFA_TOTP_TOLERANCE_SECONDS = 30;

/** Consecutive failed MFA verifies before the client is forced back to the password step */
const MFA_MAX_FAILED_VERIFY = 5;

/** Number of single-use recovery codes generated on MFA confirmation */
const MFA_RECOVERY_CODE_COUNT = 10;

/** Base32 alphabet for recovery codes (matches TOTP secrets, no ambiguous 1/I/0/O confusion beyond base32 itself) */
const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';

/** Shape of one stored recovery code */
export type StoredRecoveryCode = { hash: string; usedAt: string | null };

/**
 * Login response containing access and refresh tokens — flat by design (SPEC-operator-2fa-totp):
 * when 2FA is enabled the response is an MFA challenge (requiresMfa + mfaToken, no token fields);
 * otherwise it is the full session with requiresMfa: false.
 */
export type LoginResponse = {
  requiresMfa: boolean;
  mfaToken?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresIn: number;
  operatorId?: string;
  displayName?: string;
  roles?: string[];
  permissions?: string[];
};

/**
 * Refresh response containing new access token, and up-to-date roles and permissions
 */
export type RefreshResponse = {
  accessToken: string;
  expiresIn: number;
  roles: string[];
  permissions: string[];
};

/** Result of MFA setup start — plaintext secret/QR shown once */
export type MfaSetupResult = {
  otpauthUrl: string;
  secret: string;
  qrDataUrl: string;
};

/** Outcome of checking a TOTP-or-recovery code against an operator */
export type MfaCredentialResult = {
  ok: boolean;
  method: 'totp' | 'recovery';
  /** Index into operators.recoveryCodes when method === 'recovery' (else -1) */
  recoveryIndex: number;
};

/**
 * Service for authentication and JWT token management
 */
@injectable()
export class AuthService {
  /**
   * Per-operator consecutive failed MFA-verify counter (in-memory).
   * Cleared on a successful verify and when the threshold blocks an attempt (so the
   * client can retry after the password step). NOT reset by a successful password
   * login — otherwise re-logging in would hand out a fresh guessing budget.
   */
  private readonly mfaFailCounts = new Map<string, number>();

  constructor(@inject(AuditService) private readonly auditService: AuditService) {}

  /**
   * Hash a password using bcrypt
   * @param password - Plain text password
   * @returns Hashed password
   */
  async hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
  }

  /**
   * Verify a password against its hash
   * @param password - Plain text password
   * @param hash - Hashed password
   * @returns True if password matches
   */
  async verifyPassword(password: string, hash: string): Promise<boolean> {
    return bcrypt.compare(password, hash);
  }

  /**
   * Generate a JWT token
   * @param payload - Token payload
   * @param expiresIn - Token expiry time
   * @returns Signed JWT token
   */
  private generateToken(payload: JWTPayload, expiresIn: string): string {
    if (!process.env.JWT_SECRET) {
      throw new InvalidOperationError('JWT_SECRET not configured');
    }

    return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: expiresIn as any });
  }

  /**
   * Authenticate an operator user with email and password.
   * With 2FA disabled the behavior is unchanged (full session + requiresMfa: false).
   * With 2FA enabled a valid password only yields a short-lived MFA challenge token —
   * access/refresh tokens are issued exclusively after the TOTP/recovery step passes.
   * The 2FA branch happens strictly after password verification so login errors never
   * leak whether 2FA is enabled.
   * @param id - Operator user ID (email)
   * @param password - Plain text password
   * @returns Full login response, or an MFA challenge
   * @throws {UnauthorizedError} When credentials are invalid
   */
  async login(id: string, password: string): Promise<LoginResponse> {
    logger.info({ operatorId: id }, 'Login attempt');

    try {
      const operator = await db.query.operators.findFirst({ where: eq(operators.id, id) });

      if (!operator) {
        logger.warn({ operatorId: id }, 'Login failed: operator not found');
        throw new UnauthorizedError('Invalid credentials');
      }

      const isValidPassword = await this.verifyPassword(password, operator.password);

      if (!isValidPassword) {
        logger.warn({ operatorId: id }, 'Login failed: invalid password');
        throw new UnauthorizedError('Invalid credentials');
      }

      // NOTE: the failed-verify budget is NOT reset here — forcing back to the password
      // step must not hand out a fresh guessing budget. It resets on a successful verify
      // or on the blocked attempt itself.
      if (operator.twoFactorEnabled) {
        logger.info({ operatorId: operator.id }, 'Login password step passed, MFA required');
        return this.issueMfaChallenge(operator);
      }

      logger.info({ operatorId: operator.id, roles: operator.roles }, 'Login successful');

      return this.buildFullLoginResponse(operator);
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        throw error;
      }
      logger.error({ error, operatorId: id }, 'Login failed');
      throw new UnauthorizedError('Authentication failed');
    }
  }

  /**
   * Second step of a 2FA login: exchange a valid MFA challenge token plus a valid
   * TOTP code (or unused recovery code) for the full session.
   * @param mfaToken - Short-lived JWT (type 'mfa') from the login challenge
   * @param code - 6-digit TOTP code or a single-use recovery code
   * @returns Full login response (identical shape to a 2FA-less login)
   * @throws {UnauthorizedError} When the token is invalid/expired or the code is wrong
   */
  async verifyMfa(mfaToken: string, code: string): Promise<LoginResponse> {
    if (!process.env.JWT_SECRET) {
      throw new InvalidOperationError('JWT_SECRET not configured');
    }

    let payload: JWTPayload;
    try {
      payload = jwt.verify(mfaToken, process.env.JWT_SECRET) as JWTPayload;
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw new UnauthorizedError('MFA token expired, please log in again');
      }
      throw new UnauthorizedError('Invalid MFA token');
    }

    if (payload.type !== 'mfa') {
      throw new UnauthorizedError('Invalid MFA token');
    }

    const operator = await db.query.operators.findFirst({ where: eq(operators.id, payload.operatorId) });

    if (!operator || !operator.twoFactorEnabled) {
      throw new UnauthorizedError('Invalid MFA token');
    }

    const fails = this.mfaFailCounts.get(operator.id) ?? 0;
    if (fails >= MFA_MAX_FAILED_VERIFY) {
      this.mfaFailCounts.delete(operator.id);
      await this.auditService.logEvent('operator', operator.id, 'MFA_LOGIN_FAILED', { step: 'verify', reason: 'too-many-attempts' });
      throw new UnauthorizedError('Too many MFA attempts, please log in again');
    }

    const result = await this.checkMfaCredential(operator, code);

    if (!result.ok) {
      this.mfaFailCounts.set(operator.id, fails + 1);
      await this.auditService.logEvent('operator', operator.id, 'MFA_LOGIN_FAILED', { step: 'verify', reason: 'invalid-code' });
      logger.warn({ operatorId: operator.id, attempts: fails + 1 }, 'MFA verification failed');
      throw new UnauthorizedError('Invalid MFA code');
    }

    this.mfaFailCounts.delete(operator.id);

    if (result.method === 'recovery') {
      await this.consumeRecoveryCode(operator.id, operator.recoveryCodes ?? [], result.recoveryIndex);
      await this.auditService.logEvent('operator', operator.id, 'MFA_RECOVERY_CODE_USED', { step: 'login' }, operator.id);
    }

    logger.info({ operatorId: operator.id, method: result.method }, 'MFA verification successful');

    return this.buildFullLoginResponse(operator);
  }

  /**
   * Start MFA setup: re-verify the current password (defense against a stolen access
   * token silently enabling 2FA), generate a TOTP secret, store it encrypted, and
   * return the otpauth URI / secret / QR for provisioning the authenticator app.
   * @param context - Request context of the authenticated operator
   * @param password - Current password (re-verified via bcrypt)
   * @throws {UnauthorizedError} When the password is wrong
   * @throws {ConflictError} When 2FA is already enabled
   * @throws {NotConfiguredError} When MASTER_ENCRYPTION_KEY is unset (HTTP 503) — never a silent degradation
   */
  async startMfaSetup(context: RequestContext, password: string): Promise<MfaSetupResult> {
    const operator = await this.requireOperator(context);

    const passwordOk = await this.verifyPassword(password, operator.password);
    if (!passwordOk) {
      throw new UnauthorizedError('Invalid credentials');
    }

    if (operator.twoFactorEnabled) {
      throw new ConflictError('Two-factor authentication is already enabled for this operator');
    }

    const masterKey = this.requireMasterKey();

    const secret = generateSecret();
    const encrypted = encryptSecret(secret, masterKey);

    // Re-setup while pending rotates the pending secret (safe: setup is password-checked).
    await db
      .update(operators)
      .set({
        totpSecret: encrypted.encryptedValue,
        totpSecretIv: encrypted.iv,
        totpSecretTag: encrypted.tag,
        twoFactorPending: true,
        updatedAt: new Date(),
      })
      .where(eq(operators.id, operator.id));

    await this.auditService.logEvent('operator', operator.id, 'MFA_SETUP_STARTED', { status: 'pending' }, operator.id);

    const issuer = process.env.MFA_ISSUER_NAME || 'Bonsai';
    const otpauthUrl = generateURI({ issuer, label: operator.id, secret });
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl);

    logger.info({ operatorId: operator.id }, 'MFA setup started');

    return { otpauthUrl, secret, qrDataUrl };
  }

  /**
   * Confirm MFA setup with the first valid TOTP code: enables 2FA and returns ten
   * single-use recovery codes (bcrypt-hashed at rest, shown exactly once).
   * @param context - Request context of the authenticated operator
   * @param code - 6-digit TOTP code from the authenticator app
   */
  async confirmMfaSetup(context: RequestContext, code: string): Promise<{ recoveryCodes: string[] }> {
    const operator = await this.requireOperator(context);

    if (!operator.twoFactorPending || !operator.totpSecret || !operator.totpSecretIv || !operator.totpSecretTag) {
      throw new ConflictError('No pending two-factor authentication setup — call POST /api/auth/mfa/setup first');
    }

    const secret = this.decryptTotpSecret(operator);
    const valid = await this.verifyTotpCode(secret, code);

    if (!valid) {
      await this.auditService.logEvent('operator', operator.id, 'MFA_LOGIN_FAILED', { step: 'confirm-setup', reason: 'invalid-code' }, operator.id);
      throw new UnauthorizedError('Invalid MFA code');
    }

    const plainCodes = Array.from({ length: MFA_RECOVERY_CODE_COUNT }, () => this.generateRecoveryCode());
    const storedCodes: StoredRecoveryCode[] = [];
    for (const plain of plainCodes) {
      storedCodes.push({ hash: await this.hashPassword(plain), usedAt: null });
    }

    await db
      .update(operators)
      .set({
        twoFactorEnabled: true,
        twoFactorPending: false,
        recoveryCodes: storedCodes,
        updatedAt: new Date(),
      })
      .where(eq(operators.id, operator.id));

    await this.auditService.logEvent('operator', operator.id, 'MFA_ENABLED', { recoveryCodes: MFA_RECOVERY_CODE_COUNT }, operator.id);

    logger.info({ operatorId: operator.id }, 'MFA enabled');

    return { recoveryCodes: plainCodes };
  }

  /**
   * Disable MFA — requires either the current password or a valid TOTP/recovery code.
   * Bumps credentialVersion so outstanding refresh tokens die at next use.
   * @param context - Request context of the authenticated operator
   * @param credentials - `{ password }` or `{ code }` (TOTP or recovery code)
   */
  async disableMfa(context: RequestContext, credentials: { password?: string; code?: string }): Promise<{ success: true }> {
    const { password, code } = credentials;

    if (!password && !code) {
      throw new ValidationError('Validation failed', [
        { code: 'custom', path: ['password'], message: 'Either password or a valid TOTP/recovery code is required to disable 2FA' },
      ]);
    }

    const operator = await this.requireOperator(context);

    if (!operator.twoFactorEnabled) {
      throw new ConflictError('Two-factor authentication is not enabled for this operator');
    }

    if (password) {
      const passwordOk = await this.verifyPassword(password, operator.password);
      if (!passwordOk) {
        throw new UnauthorizedError('Invalid credentials');
      }
    } else {
      const result = await this.checkMfaCredential(operator, code!);
      if (!result.ok) {
        await this.auditService.logEvent('operator', operator.id, 'MFA_LOGIN_FAILED', { step: 'disable', reason: 'invalid-code' }, operator.id);
        throw new UnauthorizedError('Invalid MFA code');
      }
      if (result.method === 'recovery') {
        await this.consumeRecoveryCode(operator.id, operator.recoveryCodes ?? [], result.recoveryIndex);
        await this.auditService.logEvent('operator', operator.id, 'MFA_RECOVERY_CODE_USED', { step: 'disable' }, operator.id);
      }
    }

    await db
      .update(operators)
      .set({
        twoFactorEnabled: false,
        twoFactorPending: false,
        totpSecret: null,
        totpSecretIv: null,
        totpSecretTag: null,
        recoveryCodes: null,
        credentialVersion: operator.credentialVersion + 1,
        updatedAt: new Date(),
      })
      .where(eq(operators.id, operator.id));

    await this.auditService.logEvent('operator', operator.id, 'MFA_DISABLED', { credentialVersionBumped: true }, operator.id);

    logger.info({ operatorId: operator.id }, 'MFA disabled');

    return { success: true };
  }

  /**
   * Check a TOTP or recovery code against an operator (constant-time TOTP compare via otplib).
   * Does NOT consume recovery codes — call consumeRecoveryCode on success.
   * @param operator - Operator row (with totpSecret/recoveryColumns)
   * @param code - Candidate 6-digit TOTP or recovery code
   */
  async checkMfaCredential(
    operator: typeof operators.$inferSelect,
    code: string,
  ): Promise<MfaCredentialResult> {
    if (/^\d{6}$/.test(code) && operator.totpSecret && operator.totpSecretIv && operator.totpSecretTag) {
      const secret = this.decryptTotpSecret(operator);
      const valid = await this.verifyTotpCode(secret, code);
      if (valid) {
        return { ok: true, method: 'totp', recoveryIndex: -1 };
      }
      return { ok: false, method: 'totp', recoveryIndex: -1 };
    }

    // Recovery codes are longer and not pure 6-digit numerics — bcrypt-compare against unused hashes.
    const codes = operator.recoveryCodes ?? [];
    for (let i = 0; i < codes.length; i++) {
      const entry = codes[i];
      if (entry.usedAt) {
        continue;
      }
      if (await bcrypt.compare(code, entry.hash)) {
        return { ok: true, method: 'recovery', recoveryIndex: i };
      }
    }

    return { ok: false, method: 'recovery', recoveryIndex: -1 };
  }

  /**
   * Verify a TOTP or recovery code for an operator as part of a non-login flow
   * (e.g. own-password change while 2FA is on). Consumes the recovery code and
   * writes the MFA_RECOVERY_CODE_USED audit event on recovery-code success.
   * @throws {UnauthorizedError} When the code is invalid
   */
  async verifyMfaCredentialAndConsume(operator: typeof operators.$inferSelect, code: string): Promise<void> {
    const result = await this.checkMfaCredential(operator, code);

    if (!result.ok) {
      await this.auditService.logEvent('operator', operator.id, 'MFA_LOGIN_FAILED', { step: 'credential-check', reason: 'invalid-code' }, operator.id);
      throw new UnauthorizedError('Invalid MFA code');
    }

    if (result.method === 'recovery') {
      await this.consumeRecoveryCode(operator.id, operator.recoveryCodes ?? [], result.recoveryIndex);
      await this.auditService.logEvent('operator', operator.id, 'MFA_RECOVERY_CODE_USED', { step: 'credential-check' }, operator.id);
    }
  }

  /**
   * Refresh an access token using a refresh token.
   * Enforces credentialVersion (session kill): a refresh token issued before a bump
   * (2FA reset/disable, own-password change, admin password reset) is rejected.
   * @param refreshToken - Valid refresh token
   * @returns New access token
   * @throws {UnauthorizedError} When refresh token is invalid or the session was revoked
   */
  async refresh(refreshToken: string): Promise<RefreshResponse> {
    logger.debug('Token refresh attempt');

    try {
      if (!process.env.JWT_SECRET) {
        throw new InvalidOperationError('JWT_SECRET not configured');
      }

      const payload = jwt.verify(refreshToken, process.env.JWT_SECRET) as JWTPayload;

      if (payload.type !== 'refresh') {
        logger.warn({ tokenType: payload.type }, 'Invalid token type for refresh');
        throw new UnauthorizedError('Invalid refresh token');
      }

      const operator = await db.query.operators.findFirst({ where: eq(operators.id, payload.operatorId) });

      if (!operator) {
        logger.warn({ operatorId: payload.operatorId }, 'Refresh failed: operator not found');
        throw new UnauthorizedError('Invalid refresh token');
      }

      // Session kill (SPEC-operator-2fa-totp): tokens predating the migration carry no
      // credentialVersion — treat them as 0, matching the seeded column default.
      if ((payload.credentialVersion ?? 0) !== operator.credentialVersion) {
        logger.warn({ operatorId: operator.id }, 'Refresh failed: credential version mismatch (session revoked)');
        throw new UnauthorizedError('Invalid refresh token');
      }

      const newAccessToken = this.generateToken(
        { operatorId: operator.id, roles: operator.roles, type: 'access', credentialVersion: operator.credentialVersion },
        ACCESS_TOKEN_EXPIRY,
      );

      logger.info({ operatorId: operator.id, roles: operator.roles }, 'Token refreshed successfully');

      return {
        accessToken: newAccessToken,
        expiresIn: this.jwtTimeToSeconds(ACCESS_TOKEN_EXPIRY),
        roles: operator.roles,
        permissions: getPermissionsForRoles(operator.roles),
      };
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError) {
        logger.warn({ error: error.message }, 'Refresh failed: invalid token');
        throw new UnauthorizedError('Invalid refresh token');
      }
      if (error instanceof jwt.TokenExpiredError) {
        logger.warn('Refresh failed: token expired');
        throw new UnauthorizedError('Refresh token expired');
      }
      if (error instanceof UnauthorizedError) {
        throw error;
      }
      logger.error({ error }, 'Refresh failed');
      throw new UnauthorizedError('Token refresh failed');
    }
  }

  /**
   * Require an authenticated operator from the request context
   */
  private async requireOperator(context: RequestContext): Promise<typeof operators.$inferSelect> {
    if (!context?.operatorId) {
      throw new UnauthorizedError('Authentication required');
    }

    const operator = await db.query.operators.findFirst({ where: eq(operators.id, context.operatorId) });

    if (!operator) {
      throw new UnauthorizedError('Operator not found');
    }

    return operator;
  }

  /**
   * MASTER_ENCRYPTION_KEY is mandatory for MFA — 2FA cannot be enabled without it.
   * Never store a plaintext or un-encryptable secret (SPEC-operator-2fa-totp rev A).
   */
  private requireMasterKey(): Buffer {
    const raw = process.env.MASTER_ENCRYPTION_KEY;
    if (!raw) {
      throw new NotConfiguredError(
        'MASTER_ENCRYPTION_KEY environment variable is required for two-factor authentication. Generate a 32-byte key with: openssl rand -hex 32',
      );
    }
    try {
      return parseMasterKey(raw);
    } catch {
      throw new NotConfiguredError('MASTER_ENCRYPTION_KEY is invalid — use a 64-char hex or 44-char base64 string');
    }
  }

  /**
   * Decrypt the stored TOTP secret for an operator row
   */
  private decryptTotpSecret(operator: typeof operators.$inferSelect): string {
    const masterKey = this.requireMasterKey();
    try {
      return decryptSecret(operator.totpSecret!, operator.totpSecretIv!, operator.totpSecretTag!, masterKey);
    } catch (error) {
      logger.error({ error, operatorId: operator.id }, 'Failed to decrypt TOTP secret (MASTER_ENCRYPTION_KEY changed?)');
      throw new InvalidOperationError('Stored two-factor secret could not be decrypted — contact an administrator');
    }
  }

  /**
   * Constant-time TOTP verification with ±30 s tolerance (otplib window=1)
   */
  private async verifyTotpCode(secret: string, code: string): Promise<boolean> {
    const result = await verify({ secret, token: code, epochTolerance: MFA_TOTP_TOLERANCE_SECONDS });
    return result.valid === true;
  }

  /**
   * Generate a single recovery code formatted as XXXXX-XXXXX (unambiguous base32 subset)
   */
  private generateRecoveryCode(): string {
    const bytes = randomBytes(10);
    const chars = Array.from(bytes, (b) => RECOVERY_CODE_ALPHABET[b % RECOVERY_CODE_ALPHABET.length]);
    return `${chars.slice(0, 5).join('')}-${chars.slice(5).join('')}`;
  }

  /**
   * Persist single-use consumption of a recovery code (sets usedAt)
   */
  private async consumeRecoveryCode(operatorId: string, codes: StoredRecoveryCode[], index: number): Promise<void> {
    const updated = codes.map((entry, i) => (i === index ? { ...entry, usedAt: new Date().toISOString() } : entry));
    await db.update(operators).set({ recoveryCodes: updated }).where(eq(operators.id, operatorId));
  }

  /**
   * Issue the short-lived MFA challenge token after the password step passed
   */
  private issueMfaChallenge(operator: typeof operators.$inferSelect): LoginResponse {
    const mfaToken = this.generateToken({ operatorId: operator.id, roles: operator.roles, type: 'mfa' }, MFA_TOKEN_EXPIRY);

    return {
      requiresMfa: true,
      mfaToken,
      expiresIn: this.jwtTimeToSeconds(MFA_TOKEN_EXPIRY),
    };
  }

  /**
   * Build the full session response (post-TOTP or 2FA-less login) — tokens carry
   * the current credentialVersion for refresh-time session-kill enforcement.
   */
  private buildFullLoginResponse(operator: typeof operators.$inferSelect): LoginResponse {
    const payload: Omit<JWTPayload, 'type'> = {
      operatorId: operator.id,
      roles: operator.roles,
      credentialVersion: operator.credentialVersion,
    };

    const accessToken = this.generateToken({ ...payload, type: 'access' }, ACCESS_TOKEN_EXPIRY);
    const refreshToken = this.generateToken({ ...payload, type: 'refresh' }, REFRESH_TOKEN_EXPIRY);

    return {
      requiresMfa: false,
      accessToken,
      refreshToken,
      expiresIn: this.jwtTimeToSeconds(ACCESS_TOKEN_EXPIRY),
      operatorId: operator.id,
      displayName: operator.name,
      roles: operator.roles,
      permissions: getPermissionsForRoles(operator.roles),
    };
  }

  private jwtTimeToSeconds(time: string): number {
    const match = time.match(/^(\d+)([smhd])$/);
    if (!match) {
      throw new InvalidOperationError(`Invalid time format: ${time}`);
    }
    const value = parseInt(match[1], 10);
    const unit = match[2];
    switch (unit) {
      case 's':
        return value;
      case 'm':
        return value * 60;
      case 'h':
        return value * 3600;
      case 'd':
        return value * 86400;
      default:
        throw new InvalidOperationError(`Unsupported time unit: ${unit}`);
    }
  }
}
