+++
title = "Auth & Realtime WebSockets"
weight = 3
summary = "Passwords, one-time codes, passkeys, MFA, OAuth2/OIDC, sessions, scoped API keys, and realtime over /api/v1/ws."
+++

## Authentication Architecture

- **Passwords:** Hashed with **Argon2id** (`std/crypto/argon2`).
- **Access tokens:** Short-lived **Ed25519** signed JWTs (`Authorization: Bearer <token>`).
- **Refresh sessions:** Opaque random tokens stored hashed in `_sessions` with automatic rotation on `/api/v1/auth/refresh` and family revocation on replay. Signing out, a new password, or revoking the session in the Admin UI also ends its access tokens at once.
- **Browser cookies:** Every sign-in also sets `HttpOnly; SameSite=Lax` cookies, with built-in CSRF protection. They are `Secure` when the server uses TLS itself, or a proxy sends `X-Forwarded-Proto: https`.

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
- `POST /api/v1/auth/{collection}/request-password-reset` & `POST /api/v1/auth/{collection}/confirm-password-reset` (ends existing sessions on reset)
- `POST /api/v1/auth/{collection}/request-email-change` with `new_email`, and `POST /api/v1/auth/{collection}/confirm-email-change` with `token` and `password`. The email changes only when the new address is confirmed, and existing sessions end.

Users cannot change their `email`, `verified` or `password` with a plain update, except for the password together with `old_password`. The `manage` rule of the collection lets others do it.

### One-Time Codes and Magic Links

Off by default. Turn it on with `auth_options` of the collection, or in the Admin UI:

```json
{ "auth_options": { "otp": { "enabled": true, "length": 8, "duration_sec": 180 } } }
```

`request-otp` mails a code, and a link to `{app_url}/otp?collection=...&otp_id=...&code=...`. Your page at that address passes both on to `login-with-otp`. The answer of `request-otp` is the same for unknown emails. A code ends after 5 wrong tries.

### Passkeys

Turn on `auth_options.passkey.enabled`, and set `app_url` to the address of your site: browsers tie passkeys to its domain. They need HTTPS, or `http://localhost` in development (not `127.0.0.1`).

```js
const post = (path, body) => fetch("/api/v1/auth/users/passkeys/" + path, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body ?? {}),
}).then(r => r.json());

// Add a passkey to the signed-in user
const reg = await post("register/begin");
const created = await navigator.credentials.create({
  publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(reg.publicKey),
});
await post("register/finish", { challenge_id: reg.challenge_id, name: "Laptop", credential: created.toJSON() });

// Sign in, without asking for an email
const login = await post("login/begin");
const got = await navigator.credentials.get({
  publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(login.publicKey),
});
const session = await post("login/finish", { challenge_id: login.challenge_id, credential: got.toJSON() });
```

### Multi-Factor Authentication

With `auth_options.mfa.enabled`, a first sign-in is answered with status 401, the code `mfa_required` and an `mfa_id`:

```json
{ "error": { "code": "mfa_required", "message": "...", "mfa_id": "..." } }
```

Sign in with a second, different method, and send the `mfa_id` with it: in the body of `login` or `login-with-otp`, or as `?mfa_id=` when starting OAuth. If OAuth was the first method, the page in `redirect` gets `?mfa_id=...`, as long as it is on `app_url` or a CORS origin. A passkey is enough alone, because it needs both the device and a PIN or fingerprint.

`auth_options.mfa.rule`, such as `role = 'staff'`, limits this to some users.

### Impersonation

Admins can act as a user with the token from `POST /api/v1/auth/{collection}/impersonate/{id}`. It cannot be refreshed, it is listed under Sessions, and revoking it there ends it.

### OAuth2 / OIDC (PKCE `S256`)

Configure GitHub, Google, Discord, or any generic OIDC provider in Admin Settings:

1. `GET /api/v1/auth/{collection}/oauth/{provider}` — redirects to the provider with PKCE state, or returns the URL with `?mode=json`.
2. Provider redirects to `GET /api/v1/auth/{collection}/oauth/{provider}/callback` — exchanges code with PKCE `code_verifier`, links or creates the user, and issues tokens. An existing user is only linked by email if the provider says that the email is verified.

### Scoped API Keys

Create machine-to-machine API keys (`bb_...`) from the Admin UI or `POST /api/v1/admin/api-keys` with explicit scopes and optional expiration. Pass via `Authorization: Bearer bb_...` or `X-API-Key: bb_...`.

## Realtime over WebSockets (`/api/v1/ws`)

BafBase uses a single bidirectional WebSocket endpoint instead of SSE + separate POST subscription calls.

```js
const ws = new WebSocket("ws://127.0.0.1:8090/api/v1/ws");

ws.onopen = () => {
  // Optional: authenticate the socket for rule-filtered private records
  ws.send(JSON.stringify({ type: "auth", token: accessToken }));

  // Subscribe to a collection, optionally to one record_id or to those that match a filter
  ws.send(JSON.stringify({ type: "subscribe", id: "posts", collection: "posts", filter: "published = true" }));
  ws.send(JSON.stringify({ type: "subscribe", id: "comments", collection: "comments" }));
};

ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.type === "event") {
    // msg.sub_id is the id of the subscription, msg.action is "create", "update" or "delete"
    console.log(msg.sub_id, msg.action, msg.collection, msg.record);
  }
};
```

Every outgoing event is checked against the subscriber's current auth context, the filter, and the collection's rules (`list`, or `view` with a `record_id`) — clients never receive records they aren't authorized to read. Slow consumers are evicted automatically so one stalled tab cannot backpressure the server.

### Catching Up After a Reconnect

`subscribed` and `event` messages have a `cursor`. Keep the last one, and send it as `since` when you subscribe again:

```js
ws.send(JSON.stringify({ type: "subscribe", id: "posts", collection: "posts", since: lastCursor }));
```

You get one event for each record that changed in the meantime, with its present state, and then `subscribed`. If the server cannot say what you missed, it sends `resync` first, and you have to load the list again. That happens after a server restart, after a long time, and for deleted records in collections whose rules depend on the record.

### Channels, Broadcast and Presence

Channels carry messages between clients, such as typing indicators or cursors, and say who is there. Nothing is stored. They are closed until a rule in the settings opens them:

```json
{
  "channels": [
    { "pattern": "room/*", "join": "@auth.id != ''", "publish": "@auth.id != ''" },
    { "pattern": "news", "join": "", "publish": null }
  ]
}
```

The first matching pattern counts. Rules work like access rules (`null` is admins only, `""` is everyone) and can use `@auth.*` and `@channel`, the full name of the channel. A client can be in 50 channels.

```js
ws.send(JSON.stringify({ type: "join", channel: "room/42", presence: { name: "Ada" } }));
// -> { type: "joined", channel, members: [{ client_id, collection, record_id, presence }] }
// -> { type: "presence", channel, action: "join" | "update" | "leave", member } as others come and go

ws.send(JSON.stringify({ type: "broadcast", channel: "room/42", event: "typing", payload: { on: true } }));
// -> { type: "broadcast", channel, event, payload, member } to everyone else in the channel

ws.send(JSON.stringify({ type: "leave", channel: "room/42" }));
```

In library mode, `app.broadcast(channel, event, payload)` sends from the server.
