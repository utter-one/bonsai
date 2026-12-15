import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import jwt from 'jsonwebtoken';
import { generate } from 'otplib';
import { unauthed, authed, getAccessToken, getRefreshToken, resetDatabase } from '../utils';

describe('Auth API', () => {
  describe('POST /api/auth/login', () => {
    it('should login with valid credentials', async () => {
      const res = await unauthed()
        .post('/api/auth/login')
        .send({
          id: 'test@example.com',
          password: 'testpassword123',
        });
      expect(res.status).to.equal(200);
      expect(res.body.accessToken).to.be.a('string');
      expect(res.body.refreshToken).to.be.a('string');
      expect(res.body.expiresIn).to.be.a('number');
      expect(res.body.operatorId).to.equal('test@example.com');
      expect(res.body.displayName).to.equal('Test Admin');
      expect(res.body.roles).to.be.an('array');
      expect(res.body.permissions).to.be.an('array');
    });

    it('should reject with 401 for wrong password', async () => {
      const res = await unauthed()
        .post('/api/auth/login')
        .send({
          id: 'test@example.com',
          password: 'wrong-password',
        });
      expect(res.status).to.equal(401);
    });

    it('should reject with 401 for non-existent user', async () => {
      const res = await unauthed()
        .post('/api/auth/login')
        .send({
          id: 'nobody@example.com',
          password: 'does-not-matter',
        });
      expect(res.status).to.equal(401);
    });

    it('should reject with 400 for missing fields', async () => {
      const res = await unauthed()
        .post('/api/auth/login')
        .send({ id: 'test@example.com' });
      expect(res.status).to.equal(400);
    });

    it('should reject with 400 for missing password', async () => {
      const res = await unauthed()
        .post('/api/auth/login')
        .send({ password: 'testpassword123' });
      expect(res.status).to.equal(400);
    });

    it('should reject with 400 for empty body', async () => {
      const res = await unauthed()
        .post('/api/auth/login')
        .send({});
      expect(res.status).to.equal(400);
    });
  });

  describe('POST /api/auth/refresh', () => {
    it('should refresh access token with valid refresh token', async () => {
      const res = await unauthed()
        .post('/api/auth/refresh')
        .send({ refreshToken: getRefreshToken() });
      expect(res.status).to.equal(200);
      expect(res.body.accessToken).to.be.a('string');
      expect(res.body.expiresIn).to.be.a('number');
      expect(res.body.roles).to.be.an('array');
      expect(res.body.permissions).to.be.an('array');
    });

    it('should reject with 401 for invalid refresh token', async () => {
      const res = await unauthed()
        .post('/api/auth/refresh')
        .send({ refreshToken: 'invalid-token-string' });
      expect(res.status).to.equal(401);
    });

    it('should reject with 401 for access token used as refresh token', async () => {
      const res = await unauthed()
        .post('/api/auth/refresh')
        .send({ refreshToken: getAccessToken() });
      expect(res.status).to.equal(401);
    });

    it('should reject with 401 for tampered token', async () => {
      // Tamper with the token by changing a character
      const tampered = getRefreshToken().slice(0, -1) + 'x';
      const res = await unauthed()
        .post('/api/auth/refresh')
        .send({ refreshToken: tampered });
      expect(res.status).to.equal(401);
    });

    it('should reject with 400 for missing refresh token', async () => {
      const res = await unauthed()
        .post('/api/auth/refresh')
        .send({});
      expect(res.status).to.equal(400);
    });
  });

  describe('JWT token validation on protected endpoints', () => {
    beforeEach(async () => {
      await resetDatabase();
    });

    it('should reject expired access token', async () => {
      const expiredToken = jwt.sign(
        { operatorId: 'test@example.com', roles: ['super_admin'], type: 'access' },
        process.env.JWT_SECRET!,
        { expiresIn: '1s' }
      );
      await new Promise(resolve => setTimeout(resolve, 1500));

      const res = await unauthed()
        .get('/api/operators')
        .set('Authorization', `Bearer ${expiredToken}`);
      expect(res.status).to.equal(401);
    });

    it('should reject malformed token', async () => {
      const res = await unauthed()
        .get('/api/operators')
        .set('Authorization', 'Bearer not-a-valid-jwt-token');
      expect(res.status).to.equal(401);
    });

    it('should reject token with wrong type (refresh used as access)', async () => {
      const res = await unauthed()
        .get('/api/operators')
        .set('Authorization', `Bearer ${getRefreshToken()}`);
      expect(res.status).to.equal(401);
    });

    it('should reject token signed with wrong secret', async () => {
      const fakeToken = jwt.sign(
        { operatorId: 'test@example.com', roles: ['super_admin'], type: 'access' },
        'wrong-secret-key-that-is-at-least-32-chars-long',
        { expiresIn: '18h' }
      );
      const res = await unauthed()
        .get('/api/operators')
        .set('Authorization', `Bearer ${fakeToken}`);
      expect(res.status).to.equal(401);
    });

    it('should reject tampered token', async () => {
      const tampered = getAccessToken().slice(0, -1) + 'x';
      const res = await unauthed()
        .get('/api/operators')
        .set('Authorization', `Bearer ${tampered}`);
      expect(res.status).to.equal(401);
    });

    it('should reject missing Authorization header', async () => {
      const res = await unauthed().get('/api/operators');
      expect(res.status).to.equal(401);
    });

    it('should reject empty Authorization header', async () => {
      const res = await unauthed()
        .get('/api/operators')
        .set('Authorization', '');
      expect(res.status).to.equal(401);
    });

    it('should reject Authorization header without Bearer prefix', async () => {
      const res = await unauthed()
        .get('/api/operators')
        .set('Authorization', getAccessToken());
      expect(res.status).to.equal(401);
    });

    it('should accept valid access token', async () => {
      const res = await unauthed()
        .get('/api/operators')
        .set('Authorization', `Bearer ${getAccessToken()}`);
      expect(res.status).to.equal(200);
      expect(res.body.items).to.be.an('array');
    });
  });

  describe('authenticated request flow', () => {
    beforeEach(async () => {
      await resetDatabase();
    });

    it('should access a protected endpoint using the authed agent', async () => {
      const res = await authed().get('/api/profile');
      expect(res.status).to.equal(200);
      expect(res.body.id).to.equal('test@example.com');
      expect(res.body.name).to.equal('Test Admin');
    });

    it('should access multiple endpoints with the same token', async () => {
      const profileRes = await authed().get('/api/profile');
      expect(profileRes.status).to.equal(200);

      const projectsRes = await authed().get('/api/projects');
      expect(projectsRes.status).to.equal(200);
    });
  });

  describe('Operator 2FA (TOTP)', () => {
    const OPERATOR_ID = 'test@example.com';
    const PASSWORD = 'testpassword123';
    const TEST_MASTER_KEY = '0000000000000000000000000000000000000000000000000000000000000000';

    async function resetMfaLimiters(): Promise<void> {
      const seam = (globalThis as any).__TEST_RATE_LIMITS__ as { reset?: () => Promise<void> } | undefined;
      if (seam?.reset) {
        await seam.reset();
      }
    }

    // operators is excluded from resetDatabase() — guarantee a clean 2FA state per test.
    // disable requires Bearer + password: 200 when disabled, 409 when already off.
    async function ensureMfaOff(): Promise<void> {
      await authed().post('/api/auth/mfa/disable').send({ password: PASSWORD });
    }

    async function enableMfa(): Promise<{ secret: string; recoveryCodes: string[] }> {
      const setupRes = await authed().post('/api/auth/mfa/setup').send({ password: PASSWORD });
      expect(setupRes.status).to.equal(200);
      const secret = setupRes.body.secret as string;

      const code = await generate({ secret });
      const confirmRes = await authed().post('/api/auth/mfa/confirm').send({ code });
      expect(confirmRes.status).to.equal(200);

      return { secret, recoveryCodes: confirmRes.body.recoveryCodes as string[] };
    }

    async function getMfaChallenge(): Promise<string> {
      const login = await unauthed().post('/api/auth/login').send({ id: OPERATOR_ID, password: PASSWORD });
      expect(login.status).to.equal(200);
      expect(login.body.requiresMfa).to.equal(true);
      return login.body.mfaToken as string;
    }

    beforeEach(async () => {
      await resetDatabase();
      await ensureMfaOff();
      await resetMfaLimiters();
    });

    afterEach(async () => {
      process.env.RATE_LIMIT_MFA_MAX = '10000';
      process.env.MASTER_ENCRYPTION_KEY = TEST_MASTER_KEY;
      await ensureMfaOff();
      await resetMfaLimiters();
    });

    describe('setup / confirm / disable', () => {
      it('should start setup with the correct current password and return QR material', async () => {
        const res = await authed().post('/api/auth/mfa/setup').send({ password: PASSWORD });
        expect(res.status).to.equal(200);
        expect(res.body.secret).to.be.a('string').with.length(32);
        expect(res.body.otpauthUrl).to.match(/^otpauth:\/\/totp\//);
        expect(res.body.otpauthUrl).to.include('secret=');
        expect(res.body.qrDataUrl).to.match(/^data:image\/png;base64,/);
      });

      it('should reject setup with a wrong password (401) and without authentication (401)', async () => {
        const wrongPw = await authed().post('/api/auth/mfa/setup').send({ password: 'definitely-wrong' });
        expect(wrongPw.status).to.equal(401);

        const noAuth = await unauthed().post('/api/auth/mfa/setup').send({ password: PASSWORD });
        expect(noAuth.status).to.equal(401);

        const noPassword = await authed().post('/api/auth/mfa/setup').send({});
        expect(noPassword.status).to.equal(400);
      });

      it('should reject setup with 503 when MASTER_ENCRYPTION_KEY is not configured', async () => {
        delete process.env.MASTER_ENCRYPTION_KEY;
        const res = await authed().post('/api/auth/mfa/setup').send({ password: PASSWORD });
        expect(res.status).to.equal(503);
      });

      it('should confirm with a valid TOTP code and return ten recovery codes once', async () => {
        const { secret, recoveryCodes } = await enableMfa();
        expect(recoveryCodes).to.have.lengthOf(10);
        for (const code of recoveryCodes) {
          expect(code).to.match(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
        }

        // A second confirm without a pending setup conflicts.
        const again = await authed().post('/api/auth/mfa/confirm').send({ code: await generate({ secret }) });
        expect(again.status).to.equal(409);
      });

      it('should reject confirm with a wrong code (401)', async () => {
        await authed().post('/api/auth/mfa/setup').send({ password: PASSWORD });
        const res = await authed().post('/api/auth/mfa/confirm').send({ code: '123456' });
        expect(res.status).to.equal(401);
      });

      it('should reject setup while 2FA is already enabled (409)', async () => {
        await enableMfa();
        const res = await authed().post('/api/auth/mfa/setup').send({ password: PASSWORD });
        expect(res.status).to.equal(409);
      });

      it('should disable with the current password and fall back to password-only login', async () => {
        await enableMfa();
        const disable = await authed().post('/api/auth/mfa/disable').send({ password: PASSWORD });
        expect(disable.status).to.equal(200);
        expect(disable.body.success).to.equal(true);

        const login = await unauthed().post('/api/auth/login').send({ id: OPERATOR_ID, password: PASSWORD });
        expect(login.status).to.equal(200);
        expect(login.body.requiresMfa).to.equal(false);
        expect(login.body.accessToken).to.be.a('string');
      });

      it('should disable with a valid TOTP code and reject disable with neither credential', async () => {
        const { secret } = await enableMfa();
        const noCred = await authed().post('/api/auth/mfa/disable').send({});
        expect(noCred.status).to.equal(400);

        const disable = await authed().post('/api/auth/mfa/disable').send({ code: await generate({ secret }) });
        expect(disable.status).to.equal(200);
      });
    });

    describe('two-step login', () => {
      it('should issue tokens only after a valid TOTP code and never from the password step', async () => {
        const { secret } = await enableMfa();

        const challenge = await unauthed().post('/api/auth/login').send({ id: OPERATOR_ID, password: PASSWORD });
        expect(challenge.status).to.equal(200);
        expect(challenge.body.requiresMfa).to.equal(true);
        expect(challenge.body.mfaToken).to.be.a('string');
        expect(challenge.body.expiresIn).to.equal(300);
        expect(challenge.body.accessToken).to.equal(undefined);
        expect(challenge.body.refreshToken).to.equal(undefined);

        const verify = await unauthed()
          .post('/api/auth/mfa/verify')
          .send({ mfaToken: challenge.body.mfaToken, code: await generate({ secret }) });
        expect(verify.status).to.equal(200);
        expect(verify.body.requiresMfa).to.equal(false);
        expect(verify.body.accessToken).to.be.a('string');
        expect(verify.body.refreshToken).to.be.a('string');
        expect(verify.body.operatorId).to.equal(OPERATOR_ID);
        expect(verify.body.permissions).to.be.an('array');

        // The verified session actually works against protected endpoints.
        const profile = await unauthed().get('/api/profile').set('Authorization', `Bearer ${verify.body.accessToken}`);
        expect(profile.status).to.equal(200);
      });

      it('should reject wrong TOTP codes and force back to the password step after 5 failures', async () => {
        const { secret } = await enableMfa();

        for (let i = 0; i < 5; i++) {
          const mfaToken = await getMfaChallenge();
          const wrong = await unauthed().post('/api/auth/mfa/verify').send({ mfaToken, code: '000000' });
          expect(wrong.status).to.equal(401);
        }

        // Counter tripped: even the correct code is now refused until a fresh password login.
        const mfaToken = await getMfaChallenge();
        const blocked = await unauthed()
          .post('/api/auth/mfa/verify')
          .send({ mfaToken, code: await generate({ secret }) });
        expect(blocked.status).to.equal(401);
        expect(blocked.body.error).to.match(/too many/i);

        // Fresh login after the block clears the budget (blocked attempt resets the counter),
        // so the correct code passes again.
        await getMfaChallenge();
        const freshToken = await getMfaChallenge();
        const ok = await unauthed()
          .post('/api/auth/mfa/verify')
          .send({ mfaToken: freshToken, code: await generate({ secret }) });
        expect(ok.status).to.equal(200);
      });

      it('should reject an expired mfaToken with 401', async () => {
        await enableMfa();
        const expired = jwt.sign({ operatorId: OPERATOR_ID, roles: ['super_admin'], type: 'mfa' }, process.env.JWT_SECRET!, { expiresIn: '1s' });
        await new Promise((resolve) => setTimeout(resolve, 1500));

        const res = await unauthed().post('/api/auth/mfa/verify').send({ mfaToken: expired, code: '123456' });
        expect(res.status).to.equal(401);
        expect(res.body.error).to.match(/expired/i);
      });

      it('should reject the mfaToken as an access token and as a refresh token', async () => {
        await enableMfa();
        const mfaToken = await getMfaChallenge();

        const asAccess = await unauthed().get('/api/operators').set('Authorization', `Bearer ${mfaToken}`);
        expect(asAccess.status).to.equal(401);

        const asRefresh = await unauthed().post('/api/auth/refresh').send({ refreshToken: mfaToken });
        expect(asRefresh.status).to.equal(401);
      });

      it('should not leak 2FA state on a wrong password (401, no requiresMfa)', async () => {
        await enableMfa();
        const res = await unauthed().post('/api/auth/login').send({ id: OPERATOR_ID, password: 'wrong-password' });
        expect(res.status).to.equal(401);
        expect(res.body.requiresMfa).to.equal(undefined);
        expect(res.body.mfaToken).to.equal(undefined);
      });

      it('should reject mfa/verify with 429 on the dedicated limiter', async () => {
        const { secret } = await enableMfa();
        process.env.RATE_LIMIT_MFA_MAX = '1';

        const first = await unauthed()
          .post('/api/auth/mfa/verify')
          .send({ mfaToken: await getMfaChallenge(), code: await generate({ secret }) });
        expect(first.status).to.equal(200);

        const second = await unauthed()
          .post('/api/auth/mfa/verify')
          .send({ mfaToken: await getMfaChallenge(), code: await generate({ secret }) });
        expect(second.status).to.equal(429);
      });
    });

    describe('recovery codes', () => {
      it('should accept a recovery code exactly once', async () => {
        const { recoveryCodes } = await enableMfa();

        const first = await getMfaChallenge();
        const use = await unauthed().post('/api/auth/mfa/verify').send({ mfaToken: first, code: recoveryCodes[0] });
        expect(use.status).to.equal(200);
        expect(use.body.accessToken).to.be.a('string');

        const second = await getMfaChallenge();
        const reuse = await unauthed().post('/api/auth/mfa/verify').send({ mfaToken: second, code: recoveryCodes[0] });
        expect(reuse.status).to.equal(401);

        const third = await getMfaChallenge();
        const nextCode = await unauthed().post('/api/auth/mfa/verify').send({ mfaToken: third, code: recoveryCodes[1] });
        expect(nextCode.status).to.equal(200);
      });

      it('should audit recovery code usage and the full MFA lifecycle', async () => {
        const { recoveryCodes } = await enableMfa();
        const challenge = await getMfaChallenge();
        await unauthed().post('/api/auth/mfa/verify').send({ mfaToken: challenge, code: recoveryCodes[0] });
        await authed().post('/api/auth/mfa/disable').send({ password: PASSWORD });

        const logs = await authed().get(`/api/operators/${OPERATOR_ID}/audit-logs`);
        expect(logs.status).to.equal(200);
        const actions = (logs.body as { action: string }[]).map((entry) => entry.action);
        expect(actions).to.include('MFA_SETUP_STARTED');
        expect(actions).to.include('MFA_ENABLED');
        expect(actions).to.include('MFA_RECOVERY_CODE_USED');
        expect(actions).to.include('MFA_DISABLED');
      });
    });

    describe('admin reset and session kill', () => {
      it('should reset 2FA via admin endpoint and reject the operator refresh token (credentialVersion)', async () => {
        const { secret } = await enableMfa();

        // Fresh full session through both steps.
        const challenge = await getMfaChallenge();
        const session = await unauthed()
          .post('/api/auth/mfa/verify')
          .send({ mfaToken: challenge, code: await generate({ secret }) });
        expect(session.status).to.equal(200);

        const reset = await authed().post(`/api/operators/${OPERATOR_ID}/reset-mfa`).send({});
        expect(reset.status).to.equal(200);
        expect(reset.body.mfaDisabled).to.equal(true);
        expect(reset.body.credentialVersion).to.be.a('number');

        // The session that existed at reset time can no longer renew itself.
        const refresh = await unauthed().post('/api/auth/refresh').send({ refreshToken: session.body.refreshToken });
        expect(refresh.status).to.equal(401);

        // 2FA is cleared — password-only login works again.
        const login = await unauthed().post('/api/auth/login').send({ id: OPERATOR_ID, password: PASSWORD });
        expect(login.status).to.equal(200);
        expect(login.body.requiresMfa).to.equal(false);

        const logs = await authed().get(`/api/operators/${OPERATOR_ID}/audit-logs`);
        expect(logs.status).to.equal(200);
        expect((logs.body as { action: string }[]).map((entry) => entry.action)).to.include('MFA_RESET_BY_ADMIN');
      });

      it('should require OPERATOR_WRITE for reset-mfa (403 for viewer, 404 for unknown operator)', async () => {
        const created = await authed().post('/api/operators').send({ id: 'viewer-2fa@example.com', name: 'Viewer 2FA', roles: ['viewer'], password: 'viewerpass123' });
        expect(created.status).to.equal(201);

        const viewerLogin = await unauthed().post('/api/auth/login').send({ id: 'viewer-2fa@example.com', password: 'viewerpass123' });
        expect(viewerLogin.status).to.equal(200);

        const forbidden = await unauthed()
          .post(`/api/operators/${OPERATOR_ID}/reset-mfa`)
          .set('Authorization', `Bearer ${viewerLogin.body.accessToken}`)
          .send({});
        expect(forbidden.status).to.equal(403);

        const notFound = await authed().post('/api/operators/nobody-2fa@example.com/reset-mfa').send({});
        expect(notFound.status).to.equal(404);

        // operators survives resetDatabase — clean up.
        const del = await authed().delete('/api/operators/viewer-2fa@example.com').send({ version: created.body.version });
        expect(del.status).to.equal(204);
      });

      it('should clear 2FA and revoke sessions when an admin changes the operator password', async () => {
        const { secret } = await enableMfa();
        const challenge = await getMfaChallenge();
        const session = await unauthed()
          .post('/api/auth/mfa/verify')
          .send({ mfaToken: challenge, code: await generate({ secret }) });
        expect(session.status).to.equal(200);

        const current = await authed().get(`/api/operators/${OPERATOR_ID}`);
        expect(current.status).to.equal(200);
        const updated = await authed()
          .put(`/api/operators/${OPERATOR_ID}`)
          .send({ version: current.body.version, password: 'admin-reset-pass-789' });
        expect(updated.status).to.equal(200);

        // Session from before the password change is dead.
        const refresh = await unauthed().post('/api/auth/refresh').send({ refreshToken: session.body.refreshToken });
        expect(refresh.status).to.equal(401);

        // 2FA was cleared by the admin password reset.
        const login = await unauthed().post('/api/auth/login').send({ id: OPERATOR_ID, password: 'admin-reset-pass-789' });
        expect(login.status).to.equal(200);
        expect(login.body.requiresMfa).to.equal(false);

        const logs = await authed().get(`/api/operators/${OPERATOR_ID}/audit-logs`);
        expect((logs.body as { action: string }[]).map((entry) => entry.action)).to.include('MFA_RESET_BY_ADMIN');

        // Restore the original password for later tests (the admin access token is unaffected by the bump).
        const restored = await authed()
          .put(`/api/operators/${OPERATOR_ID}`)
          .send({ version: updated.body.version, password: PASSWORD });
        expect(restored.status).to.equal(200);
      });

      it('should require a TOTP/recovery code for own-password change while 2FA is on and kill all sessions', async () => {
        const { secret } = await enableMfa();
        const challenge = await getMfaChallenge();
        const session = await unauthed()
          .post('/api/auth/mfa/verify')
          .send({ mfaToken: challenge, code: await generate({ secret }) });
        expect(session.status).to.equal(200);
        const at = session.body.accessToken as string;

        const missing = await unauthed()
          .post('/api/profile')
          .set('Authorization', `Bearer ${at}`)
          .send({ oldPassword: PASSWORD, newPassword: 'another-pass-555' });
        expect(missing.status).to.equal(400);

        const wrong = await unauthed()
          .post('/api/profile')
          .set('Authorization', `Bearer ${at}`)
          .send({ oldPassword: PASSWORD, newPassword: 'another-pass-555', mfaCode: '000000' });
        expect(wrong.status).to.equal(401);

        const ok = await unauthed()
          .post('/api/profile')
          .set('Authorization', `Bearer ${at}`)
          .send({ oldPassword: PASSWORD, newPassword: 'another-pass-555', mfaCode: await generate({ secret }) });
        expect(ok.status).to.equal(200);

        // Own-password change is a credential rotation — refresh of the old session dies.
        const refresh = await unauthed().post('/api/auth/refresh').send({ refreshToken: session.body.refreshToken });
        expect(refresh.status).to.equal(401);

        // Restore the original password (mfaCode still required while 2FA is on).
        const restore = await unauthed()
          .post('/api/profile')
          .set('Authorization', `Bearer ${at}`)
          .send({ oldPassword: 'another-pass-555', newPassword: PASSWORD, mfaCode: await generate({ secret }) });
        expect(restore.status).to.equal(200);
      });
    });
  });
});
