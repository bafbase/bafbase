+++
title = "Auth & Realtime WebSockets"
weight = 3
summary = "Argon2id + Ed25519 JWTs, rotating refresh sessions, OAuth2/OIDC PKCE, scoped API keys, and /api/v1/ws."
+++

## Authentication Architecture

- **Passwords:** Hashed with **Argon2id** (`std/crypto/argon2`).
- **Access tokens:** Short-lived **Ed25519** signed JWTs (`Authorization: Bearer <token>`).
- **Refresh sessions:** Opaque random tokens stored hashed in `_sessions` with automatic rotation on `/refresh`, family revocation on replay, and instant revocation from the Admin UI or `POST /logout`.
- **Browser cookies:** Pass `?cookie=1` on login/register/refresh to receive `HttpOnly; SameSite=Lax` cookies with built-in CSRF protection.

### Register & Login

```sh
# Register (JSON or multipart/form-data when uploading an avatar)
curl -X POST http://127.0.0.1:8090/api/v1/auth/users/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"ada@example.com","password":"strongpassword","name":"Ada"}'

# Login
curl -X POST http://127.0.0.1:8090/api/v1/auth/users/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"ada@example.com","password":"strongpassword"}'
```

### Email Verification & Password Reset

Configure SMTP or HTTP mail delivery in Admin Settings (`/api/v1/admin/settings`), then use:

- `POST /api/v1/auth/{collection}/request-verification` & `POST /api/v1/auth/{collection}/confirm-verification`
- `POST /api/v1/auth/{collection}/request-password-reset` & `POST /api/v1/auth/{collection}/confirm-password-reset` (revokes existing refresh sessions on reset)

### OAuth2 / OIDC (PKCE `S256`)

Configure GitHub, Google, Discord, or any generic OIDC provider in Admin Settings:

1. `GET /api/v1/auth/{collection}/oauth/{provider}/start` — returns authorization URL + PKCE state.
2. Provider redirects to `GET /api/v1/auth/{collection}/oauth/{provider}/callback` — exchanges code with PKCE `code_verifier`, links or creates the user, and issues tokens.

### Scoped API Keys

Create machine-to-machine API keys (`bb_...`) from the Admin UI or `POST /api/v1/admin/api-keys` with explicit scopes and optional expiration. Pass via `Authorization: Bearer bb_...` or `X-API-Key: bb_...`.

## Realtime over WebSockets (`/api/v1/ws`)

BafBase uses a single bidirectional WebSocket endpoint instead of SSE + separate POST subscription calls.

```js
const ws = new WebSocket("ws://127.0.0.1:8090/api/v1/ws");

ws.onopen = () => {
  // Optional: authenticate the socket for rule-filtered private records
  ws.send(JSON.stringify({ type: "auth", token: accessToken }));

  // Subscribe to all changes in "posts" or a specific record "posts/<id>"
  ws.send(JSON.stringify({ type: "subscribe", topics: ["posts", "comments"] }));
};

ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.type === "event") {
    // msg.topic, msg.action ("create" | "update" | "delete"), msg.record
    console.log(msg.action, msg.topic, msg.record);
  }
};
```

Every outgoing event is evaluated against the subscriber's current auth context and the collection's `view` rule — clients never receive records they aren't authorized to read. Slow consumers are evicted automatically so one stalled tab cannot backpressure the server.
