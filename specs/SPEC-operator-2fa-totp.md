# SPEC: Operator 2FA (TOTP) for Bonsai

Status: ready-for-implementation · rev A (review adjudications applied) · 2026-12-15 · full background: `bonsai-2fa-research.md`
Repos: `utter-one/bonsai` (backend) + `utter-one/bonsai-console` (UI), branch `dev`.

## Rev A — review adjudications (2026-12-15)

1. **`authMiddleware` is NOT touched by this feature.** Per-request `credentialVersion` rejection is deferred to a later auth revision. `credentialVersion` ships now but is enforced only in `AuthService.refresh()` (and implicitly by re-auth on the MFA/profile endpoints) — this still closes the 14-day refresh-renewal gap.
2. **`MASTER_ENCRYPTION_KEY` missing → hard error** on MFA setup (never silent degradation).
3. **MFA setup requires the current password** (re-auth), closing the stolen-access-token lockout vector.
4. **Acceptance wording fixed**: "byte-identical" → functionally compatible additive response (the flat shape adds `requiresMfa: false` to non-2FA logins; it cannot be byte-identical).

## Scope

TOTP 2FA (RFC 6238, Google-Authenticator-compatible) for **operator interactive login**, with setup/confirm/disable UI, one-time recovery codes, admin reset, and audit events.

**Non-goals:** WebAuthn/passkeys (phase 3), SMS/email OTP, OIDC/IdP offload, 2FA for project-scoped API keys / WebSocket `/ws` auth (machine tokens — deliberately unaffected; document this). Per-request session kill in `authMiddleware` (deferred to a later auth revision — rev A decision 1).

## Deps to add (verified live Dec 2026)

`otplib@^13`, `@otplib/uri`, `qrcode` (+ `@types/qrcode`). **Not speakeasy — archived.**

## Backend — bonsai

### 1. Schema (`src/db/schema.ts`, new migration `0069_*` via `npm run db:generate`; latest existing = 0068)

```ts
// operators table additions
twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
totpSecret: text('totp_secret'),            // AES-256-GCM via src/utils/crypto.ts
totpSecretIv: text('totp_secret_iv'),       // + tag: reuse EncryptedSecret shape,
totpSecretTag: text('totp_secret_tag'),     // key = existing MASTER_ENCRYPTION_KEY
recoveryCodes: jsonb('recovery_codes').$type<{ hash: string; usedAt: string | null }[]>(),
twoFactorPending: boolean('two_factor_pending').notNull().default(false),
credentialVersion: integer('credential_version').notNull().default(0), // session kill on refresh() —
// authMiddleware enforcement is DEFERRED (rev A). Distinct from `version` (optimistic locking) —
// do not bump credential_version on ordinary operator updates.
```

JWT compatibility rule: pre-deploy tokens carry no `credentialVersion`; treat missing as `0` (`payload.credentialVersion ?? 0`), matching the seeded column default — existing sessions survive the migration untouched and are only killed by an actual bump.

### 2. Login flow (two-step)

```
POST /api/auth/login {id,password}
  pw ok + 2FA off -> LoginResponse (unchanged values; adds requiresMfa:false + absent token fields)
  pw ok + 2FA on  -> 200 { requiresMfa:true, mfaToken, expiresIn:300 }   // JWT {operatorId,roles,type:'mfa'}
  pw bad          -> 401 "Invalid credentials" (no 2FA-state leak: branch only AFTER pw check)

POST /api/auth/mfa/verify {mfaToken, code} -> LoginResponse (identical shape to today's)
  code = TOTP (otplib window=1 → ±30s) else recovery-code fallback (bcrypt, single-use, set usedAt)
```

Keep login response **flat** (`requiresMfa: boolean`, token fields optional) — no Zod union: console client is codegen'd via swagger-typescript-api and unions render as unusable anonymous types.

`JWTPayload.type`: add `'mfa'`. `middleware/auth.ts` needs **no change** (already access-only — rev A confirms: this feature never touches the middleware).

### 3. Endpoints (add RouteConfigs so `/openapi.json` stays authoritative)

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/api/auth/mfa/verify` | none | dedicated limiter: 5/15min per IP **and** per-operator (`RATE_LIMIT_MFA_MAX/WINDOW_MS`); per-operator key derived from the (unverified-decode) `operatorId` in the mfaToken body field, falling back to IP |
| POST | `/api/auth/mfa/setup` | Bearer | **requires `{password}` (current password re-verified via bcrypt; wrong pw → 401)** — closes the stolen-access-token lockout vector (rev A). Rejected (`409`) when `twoFactorEnabled` is already true. 503 `NotConfiguredError` when `MASTER_ENCRYPTION_KEY` unset (rev A). Gen secret → encrypt+store, `twoFactorPending=true` → `{otpauthUrl, secret, qrDataUrl}` (issuer env `MFA_ISSUER_NAME`, default "Bonsai") |
| POST | `/api/auth/mfa/confirm` | Bearer | verify once → `twoFactorEnabled=true`, `twoFactorPending=false` → **10 recovery codes returned once** (bcrypt at rest) |
| POST | `/api/auth/mfa/disable` | Bearer | requires `{password}` or valid `{code}` |
| POST | `/api/operators/:id/reset-mfa` | Bearer + `PERMISSIONS.OPERATOR_WRITE` (`super_admin`) | clears 2FA + bumps `credentialVersion`, audited |

### 4. AuthService (`src/services/AuthService.ts`) — new methods

`verifyMfa`, `startMfaSetup` (password-checked), `confirmMfaSetup`, `disableMfa`; `login()` branches after `verifyPassword`. Reuse `encryptSecret/decryptSecret/parseMasterKey` from `src/utils/crypto.ts`. **`startMfaSetup` throws a `NotConfiguredError`-style error (mapped to 503) when `MASTER_ENCRYPTION_KEY` is unset** — mirror `LocalSecretsManager`; never store a plaintext or un-encryptable secret, never silently degrade (rev A).

### 5. Audit (`AuditService.logEvent`)

`MFA_SETUP_STARTED · MFA_ENABLED · MFA_DISABLED · MFA_RECOVERY_CODE_USED · MFA_RESET_BY_ADMIN · MFA_LOGIN_FAILED`
(`auditLogs.action` is free-text — no schema change needed.)

### 6. Env (`compose/env.example` + README + `docs/api/authentication.md`)

Optional: `MFA_ISSUER_NAME`, `RATE_LIMIT_MFA_MAX`, `RATE_LIMIT_MFA_WINDOW_MS`. No new required vars — but **2FA requires the existing `MASTER_ENCRYPTION_KEY`**: without it `/api/auth/mfa/setup` returns 503 and 2FA cannot be enabled (documented in README + docs, rev A).

### 7. Hardening checklist (all in-scope unless marked deferred)

- [ ] Access/refresh issued **only** after TOTP pass (branch before `generateToken`).
- [ ] `credentialVersion` in JWT payload; reject in **`AuthService.refresh()`** on mismatch vs operators row (missing payload claim → `0`); bump on: 2FA reset/disable, own-password change, admin password reset → closes the 14-day refresh-renewal gap. **Per-request rejection in `authMiddleware` is explicitly OUT of scope — deferred to a later auth revision (rev A).** Consequence: after a bump, refresh tokens die immediately; already-issued access tokens remain valid until their ≤18 h expiry.
- [ ] MFA setup re-auth: current password verified in `startMfaSetup` (rev A); setup rejected while `twoFactorEnabled`; re-setup while `twoFactorPending` rotates the pending secret (setup is password-checked, so this is safe).
- [ ] Admin `updateOperator` password change → clears 2FA + audits.
- [ ] Own-password change (`POST /api/profile`) while 2FA on → require TOTP/recovery code. (Note: the credentialVersion bump kills the caller's own session — console must handle the forced re-login; see Console §4.)
- [ ] Constant-time compare via otplib — no hand-rolling.
- [ ] Per-operator failed-verify counter → force back to password step after 5 fails (in-memory `Map<operatorId, count>`, reset on success; client gets a distinct 401 body flag so it can navigate back to the password step).

### 8. Tests (extend `tests/e2e/auth.test.ts`, testcontainers pattern)

TOTP happy path · wrong code · expired mfaToken · mfaToken-rejected-as-access-token **and-as-refresh-token** · recovery code single-use · admin reset kills refresh (`credentialVersion` → `POST /api/auth/refresh` 401 after reset) · 429 on verify limiter · **setup rejects wrong current password (401)** · **setup returns 503 when `MASTER_ENCRYPTION_KEY` unset** · setup rejected while 2FA already enabled (409). Codes computable in-test via otplib + fixed secret.

## Console — bonsai-console

1. `npm run generate:api` (contract auto-refetched) — no hand-edited client. Note: flat response means token fields become `string | undefined` in generated types — `stores/auth.ts` narrows on `requiresMfa`; contained change.
2. `views/auth/LoginView.vue`: two-step state machine `credentials → otp` (6-digit `inputmode="numeric"`, "use recovery code" toggle, "back"); `mfaToken` in memory/sessionStorage.
3. `stores/auth.ts`: `login()` branches on `requiresMfa`; new `verifyMfa()` funneling into the existing `saveTokens/saveOperator/savePermissions` block — rest of app untouched.
4. `components/modals/ProfileEditModal.vue`: "Two-factor authentication" card — Enable (**current password field** + QR `<img :src="qrDataUrl">` + manual secret + confirm) → recovery codes shown/downloaded once → Disable (password prompt). Password change while 2FA on → TOTP/recovery prompt + forced re-login after success.
5. `views/administration/OperatorEditView.vue`: permission-gated "Reset 2FA" button.
6. Router/guards: no changes (mfaToken never becomes a session).

## Phasing

| Phase | Scope | Est. |
|---|---|---|
| 1 | schema+migration 0069, setup (password-checked)/confirm/disable, two-step login, console login step, QR, tests | 3–4 d |
| 2 | recovery codes, admin reset, `credentialVersion` (refresh-enforced), audit, docs, optional `REQUIRE_2FA` enforcement flag — **server-side gating, not just console redirect** | 2 d |
| 3 (opt) | WebAuthn/passkeys (`@simplewebauthn/server|browser`), per-role 2FA policy in `permissions.ts`, **`authMiddleware` per-request `credentialVersion` rejection (deferred rev A item)** | 4–6 d |

## Acceptance criteria

- Operator with 2FA on: cannot obtain any access/refresh token without a valid TOTP or unused recovery code.
- Operator without 2FA: login remains **functionally identical** — the response gains an additive `requiresMfa: false` plus optional/absent MFA fields; existing clients keep working unchanged; behavior (status codes, token issuance) is untouched (zero migration friction; opt-in per operator).
- Admin can reset a locked-out operator; that reset immediately invalidates that operator's outstanding **refresh tokens** (`credentialVersion` mismatch); already-issued access tokens expire out ≤18 h — per-request kill via `authMiddleware` is a deferred, later-auth-revision concern (rev A).
- MFA setup without the current password fails; setup without `MASTER_ENCRYPTION_KEY` returns a hard 503 — never a silent or plaintext degradation.
- All MFA lifecycle events visible in the audit log UI; OpenAPI + generated console types reflect everything after `generate:api`.
