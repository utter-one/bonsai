# Authentication

Bonsai Backend uses **JWT-based authentication** for operator access and **API key authentication** for programmatic access.

For more information, see the [Authentication & Permissions](../guide/authentication) guide.

## Login

Authenticate with operator credentials to receive a JWT token pair.

```http
POST /api/auth/login
Content-Type: application/json
```

**Request Body**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | `string` (min 1) | Yes | Operator user ID or email |
| `password` | `string` (min 1) | Yes | Operator user password |

```json
{
  "id": "operator@example.com",
  "password": "your-password"
}
```

**Response** `200 OK`

```json
{
  "accessToken": "eyJ...",
  "refreshToken": "eyJ...",
  "expiresIn": 64800,
  "operatorId": "operator@example.com",
  "displayName": "Operator User",
  "roles": ["super_admin"]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `requiresMfa` | `boolean` | `true` when the operator has 2FA enabled and a second step is required (see below); `false` for a normal session |
| `accessToken` | `string` | JWT access token (short-lived) — absent during the MFA challenge |
| `refreshToken` | `string` | JWT refresh token (long-lived) — absent during the MFA challenge |
| `expiresIn` | `integer` | Access token expiry in seconds (or the 300 s mfaToken expiry during the MFA challenge) |
| `operatorId` | `string` | Operator user ID |
| `displayName` | `string` | Operator display name |
| `roles` | `string[]` | Array of role identifiers |
| `permissions` | `string[]` | Effective permissions derived from assigned roles (deduplicated union) |

**MFA challenge response** (2FA enabled — password step passed only)

```json
{
  "requiresMfa": true,
  "mfaToken": "eyJ...",
  "expiresIn": 300
}
```

Exchange the `mfaToken` for a full session at `POST /api/auth/mfa/verify` (see
[Two-Factor Authentication](#two-factor-authentication-2fa)). A failed password attempt
returns the same `401` regardless of whether the account has 2FA enabled — login errors
never leak 2FA state.

**Error Responses**

| Status | Description |
|--------|-------------|
| `400` | Invalid request body |
| `401` | Invalid credentials |
| `429` | Too many login attempts — rate limit exceeded |

## Using the Token

Include the access token in the `Authorization` header of subsequent requests:

```http
Authorization: Bearer <accessToken>
```

## Refresh Token

Exchange a refresh token for a new access token.

```http
POST /api/auth/refresh
Content-Type: application/json
```

**Request Body**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `refreshToken` | `string` (min 1) | Yes | Valid refresh token from login |

```json
{
  "refreshToken": "<refreshToken>"
}
```

**Response** `200 OK`

```json
{
  "accessToken": "eyJ...",
  "expiresIn": 900
}
```

| Field | Type | Description |
|-------|------|-------------|
| `accessToken` | `string` | New JWT access token |
| `expiresIn` | `integer` | Access token expiry in seconds |
| `roles` | `string[]` | Up-to-date array of role identifiers (re-fetched from database) |
| `permissions` | `string[]` | Up-to-date effective permissions derived from current roles |

**Error Responses**

| Status | Description |
|--------|-------------|
| `400` | Invalid request body |
| `401` | Invalid, expired, or revoked refresh token |
| `429` | Too many requests — rate limit exceeded |

Refresh tokens are invalidated immediately when the operator's credential version is
bumped: a 2FA reset by an admin, the operator disabling 2FA, or any password change
(own or admin-initiated) already logs the operator out of that session path.

## Two-Factor Authentication (2FA)

Operators can enable TOTP two-factor authentication (RFC 6238, compatible with Google
Authenticator and similar apps), plus ten single-use recovery codes. 2FA is opt-in per
operator and applies to **interactive login only** — project-scoped API keys and
WebSocket `/ws` authentication use machine tokens and are deliberately unaffected.

Enabling 2FA requires the `MASTER_ENCRYPTION_KEY` (TOTP secrets are stored AES-256-GCM
encrypted with it). Without it, `POST /api/auth/mfa/setup` returns `503`.

### Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/auth/mfa/verify` | `mfaToken` | Second login step: TOTP or recovery code → full session |
| `POST` | `/api/auth/mfa/setup` | Bearer + current password | Generate the TOTP secret; returns `otpauthUrl`, `secret`, `qrDataUrl` |
| `POST` | `/api/auth/mfa/confirm` | Bearer + TOTP code | Enable 2FA; returns the 10 recovery codes **once** |
| `POST` | `/api/auth/mfa/disable` | Bearer + password or code | Turn 2FA off (kills outstanding refresh tokens) |
| `POST` | `/api/operators/:id/reset-mfa` | Bearer + `OPERATOR_WRITE` | Admin reset for a locked-out operator (audited, kills their sessions) |

### Login flow

1. `POST /api/auth/login` with correct credentials → `requiresMfa: true` + `mfaToken` (300 s TTL).
2. `POST /api/auth/mfa/verify` with `{ mfaToken, code }` where `code` is the current
   6-digit TOTP code (±30 s tolerance) or an unused recovery code → the same full
   `LoginResponse` a 2FA-less login returns. Access and refresh tokens are issued **only**
   after this step.

After 5 consecutive wrong codes the `mfaToken` is rejected and the client must log in
with the password again. Recovery codes are single-use and consumed on use.

### Session revocation

Every operator has a `credentialVersion` embedded in their tokens. A bump — 2FA reset or
disable, own-password change, admin password reset — makes all refresh tokens issued
before it fail with `401`. Already-issued access tokens remain valid until their
expiry (≤18 h); per-request revocation middleware is planned as a later auth revision.
Changing your own password while 2FA is enabled additionally requires a valid
`mfaCode` (TOTP or recovery code).

### Configuration

| Variable | Default | Purpose |
|----------|---------|---------|
| `MFA_ISSUER_NAME` | `Bonsai` | Issuer label shown in authenticator apps |
| `RATE_LIMIT_MFA_MAX` | `5` | Verify attempts per window, per IP **and** per operator |
| `RATE_LIMIT_MFA_WINDOW_MS` | `900000` | Verify limiter window (15 minutes) |

All MFA lifecycle events (`MFA_SETUP_STARTED`, `MFA_ENABLED`, `MFA_DISABLED`,
`MFA_RECOVERY_CODE_USED`, `MFA_RESET_BY_ADMIN`, `MFA_LOGIN_FAILED`) are written to the
audit log and visible in the audit UI.

## Rate Limiting

Authentication endpoints are protected by IP-based rate limiting to prevent brute-force attacks.

| Endpoint | Limit | Window |
|----------|-------|--------|
| `POST /api/auth/login` | 10 requests per IP | 15 minutes |
| `POST /api/auth/refresh` | 10 requests per IP | 15 minutes |
| `POST /api/auth/mfa/verify` | 5 requests per IP **and** per operator | 15 minutes |

When the limit is exceeded, the server responds with `429 Too Many Requests`:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 847
Content-Type: application/json
```

```json
{
  "error": "Too many login attempts, please try again later"
}
```

The `Retry-After` header indicates the number of seconds to wait before retrying.

Limits are configurable via environment variables — see `RATE_LIMIT_AUTH_WINDOW_MS`, `RATE_LIMIT_AUTH_MAX`, `RATE_LIMIT_MFA_WINDOW_MS` and `RATE_LIMIT_MFA_MAX` in the deployment configuration.

## API Keys

API keys are scoped to a project and are used **exclusively for WebSocket real-time conversation authentication**. They are not a substitute for JWT tokens and cannot be used to access the REST API.

See [API Keys](./api-keys) for managing API keys and [WebSocket](./websocket) for how they are used during connection authentication.

## Roles & Permissions

The system uses role-based access control (RBAC). Permissions follow the `entity:action` format (e.g., `project:read`, `stage:write`, `operator:delete`).

### Available Roles

| Role | Description |
|------|-------------|
| `super_admin` | Full system access with all permissions |
| `content_manager` | Manage content entities (agents, stages, knowledge, etc.) |
| `support` | View and assist with user-related issues |
| `developer` | Technical access for development and debugging |
| `viewer` | Read-only access to most entities |

### Role Permissions

#### `super_admin`

Has every permission in the system.

| Entity | Permissions |
|--------|-------------|
| `operator` | `read`, `write`, `delete` |
| `user` | `read`, `write`, `delete` |
| `project` | `read`, `write`, `delete` |
| `agent` | `read`, `write`, `delete` |
| `conversation` | `read`, `write`, `delete` |
| `stage` | `read`, `write`, `delete` |
| `classifier` | `read`, `write`, `delete` |
| `context_transformer` | `read`, `write`, `delete` |
| `tool` | `read`, `write`, `delete` |
| `global_action` | `read`, `write`, `delete` |
| `guardrail` | `read`, `write`, `delete` |
| `sample_copy` | `read`, `write`, `delete` |
| `copy_decorator` | `read`, `write`, `delete` |
| `environment` | `read`, `write`, `delete` |
| `knowledge` | `read`, `write`, `delete` |
| `issue` | `read`, `write`, `delete` |
| `provider` | `read`, `write`, `delete` |
| `api_key` | `read`, `write`, `delete` |
| `secrets` | `read`, `delete`, `reveal` |
| `tester` | `read`, `write`, `delete` |
| `scenario` | `read`, `write`, `delete` |
| `scenario_run` | `read`, `write` |
| `benchmark` | `read`, `write`, `run` |
| `migration` | `export`, `import` |
| `system` | `config` |
| `audit` | `read` |
| `analytics` | `read` |

#### `content_manager`

Manages content entities. Has read/write across most entities but cannot delete projects, agents, users, conversations, or stages, and has no operator or system access.

| Entity | Permissions |
|--------|-------------|
| `user` | `read`, `write` |
| `project` | `read`, `write` |
| `agent` | `read`, `write` |
| `conversation` | `read`, `write` |
| `stage` | `read`, `write` |
| `classifier` | `read`, `write` |
| `context_transformer` | `read`, `write` |
| `tool` | `read`, `write` |
| `global_action` | `read`, `write` |
| `guardrail` | `read`, `write` |
| `sample_copy` | `read`, `write` |
| `copy_decorator` | `read`, `write` |
| `knowledge` | `read`, `write` |
| `provider` | `read`, `write` |
| `api_key` | `read`, `write`, `delete` |
| `secrets` | `read`, `delete` |
| `tester` | `read`, `write`, `delete` |
| `scenario` | `read`, `write`, `delete` |
| `scenario_run` | `read`, `write` |
| `audit` | `read` |
| `analytics` | `read` |

#### `support`

Limited write access focused on users and issues. Primarily a read role with write on users and issues.

| Entity | Permissions |
|--------|-------------|
| `user` | `read`, `write` |
| `project` | `read` |
| `conversation` | `read` |
| `issue` | `read`, `write` |
| `audit` | `read` |

#### `developer`

Read-only access across all technical entities plus system configuration. No write or delete permissions except `system:config`.

| Entity | Permissions |
|--------|-------------|
| `user` | `read` |
| `project` | `read` |
| `agent` | `read` |
| `conversation` | `read` |
| `stage` | `read` |
| `classifier` | `read` |
| `context_transformer` | `read` |
| `tool` | `read` |
| `global_action` | `read` |
| `guardrail` | `read` |
| `sample_copy` | `read` |
| `copy_decorator` | `read` |
| `knowledge` | `read` |
| `issue` | `read` |
| `provider` | `read` |
| `api_key` | `read` |
| `tester` | `read` |
| `scenario` | `read` |
| `scenario_run` | `read` |
| `system` | `config` |
| `audit` | `read` |
| `analytics` | `read` |

#### `viewer`

Strictly read-only access. Same entity coverage as `developer` but without `system:config`.

| Entity | Permissions |
|--------|-------------|
| `user` | `read` |
| `project` | `read` |
| `agent` | `read` |
| `conversation` | `read` |
| `stage` | `read` |
| `classifier` | `read` |
| `context_transformer` | `read` |
| `tool` | `read` |
| `global_action` | `read` |
| `guardrail` | `read` |
| `sample_copy` | `read` |
| `copy_decorator` | `read` |
| `knowledge` | `read` |
| `issue` | `read` |
| `provider` | `read` |
| `api_key` | `read` |
| `tester` | `read` |
| `scenario` | `read` |
| `scenario_run` | `read` |
| `audit` | `read` |
| `analytics` | `read` |
