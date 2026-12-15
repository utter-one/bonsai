# Authentication & Permissions

Bonsai Backend uses two authentication mechanisms: **JWT tokens** for operator REST API access, and **API keys** for WebSocket conversation sessions.

## Operator Authentication (JWT)

### Login

Operators authenticate by posting credentials to the login endpoint:

```bash
curl -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{ "id": "operator", "password": "your-password" }'
```

The response includes an **access token** and a **refresh token**:

```json
{
  "accessToken": "eyJhbG...",
  "refreshToken": "eyJhbG...",
  "operatorId": "operator",
  "roles": ["super_admin"]
}
```

> If the operator has **two-factor authentication** enabled, the password step only returns
> an MFA challenge (`requiresMfa: true` with a short-lived `mfaToken`) instead of tokens —
> see [Two-Factor Authentication (2FA)](#two-factor-authentication-2fa).

### Using Tokens

Include the access token in the `Authorization` header:

```
Authorization: Bearer eyJhbG...
```

### Refreshing Tokens

When the access token expires, use the refresh token to obtain a new pair:

```bash
curl -X POST http://localhost:3000/api/auth/refresh \
  -H "Content-Type: application/json" \
  -d '{ "refreshToken": "eyJhbG..." }'
```

```mermaid
sequenceDiagram
    participant O as Operator
    participant A as API
    O->>A: POST /api/auth/login { id, password }
    A->>O: { accessToken, refreshToken }
    O->>A: GET /api/... Authorization: Bearer accessToken
    A->>O: 200 OK
    Note over O,A: Access token expires
    O->>A: GET /api/... Authorization: Bearer expiredToken
    A->>O: 401 Unauthorized
    O->>A: POST /api/auth/refresh { refreshToken }
    A->>O: { accessToken, refreshToken }
    O->>A: GET /api/... Authorization: Bearer newToken
    A->>O: 200 OK
```

### Two-Factor Authentication (2FA)

Operators can protect interactive sign-in with TOTP (RFC 6238 — Google Authenticator and
compatible apps) plus ten single-use recovery codes. Enabling 2FA requires
`MASTER_ENCRYPTION_KEY` (TOTP secrets are stored encrypted with it).

**Login flow with 2FA enabled**

1. `POST /api/auth/login` with correct credentials → `{ requiresMfa: true, mfaToken }` (300 s).
   Access and refresh tokens are **never** issued at this step.
2. `POST /api/auth/mfa/verify` with `{ mfaToken, code }` — the current 6-digit TOTP code
   (±30 s tolerance) or an unused recovery code — → the normal token pair.

Five consecutive wrong codes force a fresh password login. Enabling 2FA from the console
(→ Profile) re-verifies the current password before generating the secret; an admin can
reset a locked-out operator's 2FA (`POST /api/operators/:id/reset-mfa`), which also
revokes that operator's outstanding sessions.

**Session revocation:** password changes and 2FA reset/disable bump a per-operator
credential version — refresh tokens issued before it are rejected immediately; access
tokens expire out (≤18 h).

**Not affected:** project-scoped API keys and WebSocket `/ws` authentication use machine
tokens and deliberately bypass operator 2FA.

All MFA lifecycle events (`MFA_SETUP_STARTED`, `MFA_ENABLED`, `MFA_DISABLED`,
`MFA_RECOVERY_CODE_USED`, `MFA_RESET_BY_ADMIN`, `MFA_LOGIN_FAILED`) land in the audit log.
Full endpoint reference: [API Reference → Authentication](/api/authentication).

## Role-Based Access Control (RBAC)

Operators are assigned one or more roles. Each role carries a set of permissions in `entity:action` format.

### Roles

| Role | Description |
|---|---|
| `super_admin` | Full system access — all permissions |
| `content_manager` | Manage content entities: projects, agents, stages, classifiers, transformers, tools, knowledge, providers, API keys |
| `support` | View projects and conversations, manage users and issues |
| `developer` | Read-only access to most entities plus system configuration |
| `viewer` | Read-only access to most entities |

### Permissions

Permissions follow the `entity:action` pattern:

| Entity | Read | Write | Delete |
|---|---|---|---|
| Operator | `operator:read` | `operator:write` | `operator:delete` |
| User | `user:read` | `user:write` | `user:delete` |
| Project | `project:read` | `project:write` | `project:delete` |
| Agent | `agent:read` | `agent:write` | `agent:delete` |
| Stage | `stage:read` | `stage:write` | `stage:delete` |
| Classifier | `classifier:read` | `classifier:write` | `classifier:delete` |
| Context Transformer | `context_transformer:read` | `context_transformer:write` | `context_transformer:delete` |
| Tool | `tool:read` | `tool:write` | `tool:delete` |
| Global Action | `global_action:read` | `global_action:write` | `global_action:delete` |
| Guardrail | `guardrail:read` | `guardrail:write` | `guardrail:delete` |
| Sample Copy | `sample_copy:read` | `sample_copy:write` | `sample_copy:delete` |
| Copy Decorator | `copy_decorator:read` | `copy_decorator:write` | `copy_decorator:delete` |
| Knowledge | `knowledge:read` | `knowledge:write` | `knowledge:delete` |
| Conversation | `conversation:read` | `conversation:write` | `conversation:delete` |
| Issue | `issue:read` | `issue:write` | `issue:delete` |
| Provider | `provider:read` | `provider:write` | `provider:delete` |
| API Key | `api_key:read` | `api_key:write` | `api_key:delete` |
| Environment | `environment:read` | `environment:write` | `environment:delete` |
| Secrets | `secrets:read` | `secrets:reveal` | `secrets:delete` |
| Tester | `tester:read` | `tester:write` | `tester:delete` |
| Scenario | `scenario:read` | `scenario:write` | `scenario:delete` |
| Scenario Run | `scenario_run:read` | `scenario_run:write` | — |
| Benchmark | `benchmark:read` | `benchmark:write` | `benchmark:run` |
| Migration | `migration:export` | `migration:import` | — |
| System | `system:config` | — | — |
| Audit | `audit:read` | — | — |
| Analytics | `analytics:read` | — | — |

### Defense in Depth

Security is enforced at two layers:

1. **Controller layer** — `checkPermissions()` validates the request before processing
2. **Service layer** — `requirePermission()` ensures security even when services are called internally

## API Keys {#api-keys}

API keys provide authentication for WebSocket conversation sessions. They are scoped to a project and used by client applications (web apps, mobile apps, kiosks).

### Creating an API Key

```bash
curl -X POST http://localhost:3000/api/projects/my-project/api-keys \
  -H "Authorization: Bearer eyJhbG..." \
  -H "Content-Type: application/json" \
  -d '{ "name": "Production Web App" }'
```

The response includes the **full key** — this is the only time it's shown:

```json
{
  "id": "key-uuid",
  "name": "Production Web App",
  "key": "bonsai_abcdef123456...",
  "keyPreview": "bonsai_abc...456",
  "isActive": true
}
```

### Using API Keys

API keys are used exclusively for WebSocket authentication. The client sends the key in the `auth` message after connecting:

```json
{
  "type": "auth",
  "apiKey": "bonsai_abcdef123456..."
}
```

```mermaid
sequenceDiagram
    participant O as Operator
    participant R as REST API
    participant C as Client App
    participant W as WebSocket
    O->>R: POST /api/projects/:id/api-keys { name }
    R->>O: { key: "bonsai_..." }
    Note over O,C: Key distributed to client application
    C->>W: connect ws://host/ws
    C->>W: auth { apiKey: "bonsai_..." }
    W->>C: auth { sessionId, projectSettings }
    Note over C,W: Session ready for conversations
```

### Managing API Keys

- **List** — `GET /api/projects/:projectId/api-keys`
- **Deactivate** — Update `isActive` to `false` to disable without deleting
- **Delete** — `DELETE /api/projects/:projectId/api-keys/:id`

Deactivated keys are immediately rejected on WebSocket authentication attempts.

## Initial Setup

When the system has no operator accounts, the setup endpoint is available:

```bash
POST /api/setup/initial-operator
```

This creates the first super operator account. The endpoint is disabled after the first operator is created.

## Audit Logs

All write operations are recorded in the audit log with:

- Who performed the action (`userId`)
- What action was taken (`action`)
- Which entity was affected (`entityId`, `entityType`)
- Previous state (`oldEntity`) and new state (`newEntity`)
- Timestamp

Audit logs are read-only and accessible to users with the `audit:read` permission.
