+++
title = "API Reference"
weight = 4
summary = "Complete HTTP and WebSocket endpoint reference for /api/v1."
+++

All API endpoints live under `/api/v1` and speak JSON (plus `multipart/form-data` for file uploads).

## Health & Records

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/v1/health` | Health check (`{"status":"ok"}`) |
| `GET` | `/api/v1/c/{col}` | List records (`filter`, `sort`, `page`, `per_page`, `expand`, `fields`) |
| `GET` | `/api/v1/c/{col}/{id}` | Fetch single record (`expand`, `fields`) |
| `POST` | `/api/v1/c/{col}` | Create record (JSON or `multipart/form-data`) |
| `PATCH` | `/api/v1/c/{col}/{id}` | Update record (JSON or `multipart/form-data`) |
| `DELETE` | `/api/v1/c/{col}/{id}` | Delete record (cleans up attached files) |
| `POST` | `/api/v1/batch` | Execute multiple create/update/delete ops in a single SQL transaction |

### Transactional Batch Example

```json
POST /api/v1/batch
{
  "requests": [
    { "method": "POST", "collection": "orders", "body": { "total": 4200 } },
    { "method": "PATCH", "collection": "inventory", "id": "...", "body": { "qty": 9 } }
  ]
}
```

If any operation fails validation or an access rule, the entire transaction rolls back cleanly.

## Files & Thumbnails

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/v1/files/{col}/{id}/{name}` | Download file; append `?thumb=200x200` for cached JPEG/PNG resize |
| `POST` | `/api/v1/files/token` | Mint a short-lived signed `?token=...` for protected files (`<img>` / downloads) |

## Auth Collections

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/v1/auth/{col}/register` | Register a user (JSON or `multipart/form-data`) |
| `POST` | `/api/v1/auth/{col}/login` | Authenticate with email + password |
| `POST` | `/api/v1/auth/{col}/refresh` | Rotate refresh token and issue a fresh access JWT |
| `POST` | `/api/v1/auth/{col}/logout` | Revoke the active refresh session |
| `GET` | `/api/v1/auth/{col}/me` | Return the currently authenticated record |
| `POST` | `/api/v1/auth/{col}/request-verification` | Send email verification token |
| `POST` | `/api/v1/auth/{col}/confirm-verification` | Verify user email with token |
| `POST` | `/api/v1/auth/{col}/request-password-reset` | Send password reset token |
| `POST` | `/api/v1/auth/{col}/confirm-password-reset` | Reset password and revoke old sessions |
| `GET` | `/api/v1/auth/{col}/oauth/{provider}/start` | Start OAuth2/OIDC PKCE flow |
| `GET` | `/api/v1/auth/{col}/oauth/{provider}/callback` | Complete OAuth2/OIDC callback |

## Realtime

| Protocol | Path | Description |
| --- | --- | --- |
| `WS` | `/api/v1/ws` | Bidirectional WebSocket (`auth`, `subscribe`, `unsubscribe`, `ping` / `event`) |

## Admin Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/v1/admin/status` | Check whether initial admin setup is required |
| `POST` | `/api/v1/admin/setup` | Create first admin (requires one-time `setup_token` from stdout) |
| `POST` | `/api/v1/admin/login` | Admin login |
| `GET` / `POST` | `/api/v1/admin/collections` | List or create collections |
| `PATCH` / `DELETE` | `/api/v1/admin/collections/{name}` | Update or drop a collection |
| `GET` / `PATCH` | `/api/v1/admin/settings` | Read or update CORS, mailer, OAuth providers, retention |
| `GET` / `POST` / `DELETE` | `/api/v1/admin/api-keys` | Manage scoped API keys |
| `GET` / `POST` / `DELETE` | `/api/v1/admin/webhooks` | Manage HMAC-signed outbound webhooks |
| `GET` / `DELETE` | `/api/v1/admin/sessions` | Inspect and revoke active user/admin sessions |
| `GET` | `/api/v1/admin/logs` | Query structured request logs from `logs.emsql` |
| `GET` / `POST` | `/api/v1/admin/backups` | List, create, download, or restore online `.zip` backups |
