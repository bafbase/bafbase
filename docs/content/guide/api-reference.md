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
| `GET` | `/api/v1/c/{col}` | List records (`filter`, `search`, `sort`, `page` or `cursor`, `per_page`, `expand`, `fields`) |
| `GET` | `/api/v1/c/{col}/aggregate` | Counts, sums and the like (`select`, `group_by`, `filter`, `sort`, `limit`) |
| `GET` | `/api/v1/c/{col}/{id}` | Fetch single record (`expand`, `fields`) |
| `POST` | `/api/v1/c/{col}` | Create record (JSON or `multipart/form-data`) |
| `PUT` | `/api/v1/c/{col}` | Upsert: update the record with the `id` in the body, or create it |
| `PATCH` | `/api/v1/c/{col}/{id}` | Update record (JSON or `multipart/form-data`) |
| `DELETE` | `/api/v1/c/{col}/{id}` | Delete record (cleans up attached files) |
| `POST` | `/api/v1/batch` | Execute multiple create/update/upsert/delete ops in a single SQL transaction |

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

If any operation fails validation or an access rule, the entire transaction rolls back cleanly. Methods are `POST`, `PATCH`, `PUT` (upsert) and `DELETE`.

### Pages and Cursors

`page` and `per_page` are the simplest. For long lists, pass the `next_cursor` of a response as `cursor` to get the records after it. That stays fast and does not skip or repeat records when others are added. Keep the same `sort` and `filter`. The last page has no `next_cursor`.

### Changing a Value Without Reading It

As in PocketBase, a `+` or `-` in the key of a create or update changes the value that is there:

| Key | Effect |
| --- | --- |
| `"views+": 1`, `"stock-": 2` | Adds to or subtracts from a number, without losing changes made at the same time |
| `"tags+": "new"`, `"+tags": "new"` | Appends or prepends to a multi-value field |
| `"tags-": ["old"]` | Removes from a multi-value field |

### Aggregates

```sh
curl 'http://127.0.0.1:8090/api/v1/c/orders/aggregate?select=count,sum(total),avg(total)&group_by=status&sort=-count'
# {"items":[{"status":"paid","count":12,"sum_total":4200,"avg_total":350}, ...]}
```

`select` takes `count`, `count(f)`, `sum(f)`, `avg(f)`, `min(f)` and `max(f)`. The `list` rule applies, so results only count records that the caller can list. There is no grouping by day or month yet, because emsql has no date functions.

## Files & Thumbnails

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/v1/files/{col}/{id}/{name}` | Download file; append `?thumb=200x200` for cached JPEG/PNG resize, or `?download=1` to save it. Supports `Range` and `ETag` |
| `POST` | `/api/v1/files/token` | Mint a short-lived signed `?token=...` for protected files (`<img>` / downloads) |

## Auth Collections

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/v1/auth/{col}/methods` | Which ways to sign in are enabled |
| `POST` | `/api/v1/auth/{col}/register` | Register a user (JSON or `multipart/form-data`) |
| `POST` | `/api/v1/auth/{col}/login` | Sign in with `email` and `password` |
| `POST` | `/api/v1/auth/{col}/request-otp` | Mail a one-time code and link to `email`; returns `otp_id` |
| `POST` | `/api/v1/auth/{col}/login-with-otp` | Sign in with `otp_id` and `code` |
| `POST` | `/api/v1/auth/{col}/passkeys/login/begin`, `.../finish` | Sign in with a passkey |
| `POST` | `/api/v1/auth/{col}/passkeys/register/begin`, `.../finish` | Add a passkey to the signed-in user |
| `GET` / `DELETE` | `/api/v1/auth/{col}/passkeys`, `.../passkeys/{id}` | List or remove passkeys of the signed-in user |
| `GET` | `/api/v1/auth/{col}/oauth` | List enabled OAuth2/OIDC providers |
| `GET` | `/api/v1/auth/{col}/oauth/{provider}` | Start the PKCE flow (`redirect` for where to go after it, `mode=json` to get the URL instead of a redirect) |
| `GET` | `/api/v1/auth/{col}/oauth/{provider}/callback` | Complete OAuth2/OIDC callback |
| `POST` | `/api/v1/auth/{col}/request-verification` | Send email verification token |
| `POST` | `/api/v1/auth/{col}/confirm-verification` | Verify user email with token |
| `POST` | `/api/v1/auth/{col}/request-password-reset` | Send password reset token |
| `POST` | `/api/v1/auth/{col}/confirm-password-reset` | Reset password and end all sessions |
| `POST` | `/api/v1/auth/{col}/request-email-change` | Mail a token to `new_email` (signed in) |
| `POST` | `/api/v1/auth/{col}/confirm-email-change` | Change the email with `token` and `password`, and end all sessions |
| `POST` | `/api/v1/auth/{col}/impersonate/{id}` | Admins only: access token of a user, for `duration_sec` |
| `POST` | `/api/v1/auth/refresh` | Rotate refresh token and issue a fresh access JWT |
| `POST` | `/api/v1/auth/logout` | End the current session |
| `POST` | `/api/v1/auth/logout-all` | End all sessions of the signed-in user |
| `GET` | `/api/v1/auth/me` | Return the currently signed-in record or admin |

## Realtime

| Protocol | Path | Description |
| --- | --- | --- |
| `WS` | `/api/v1/ws` | Bidirectional WebSocket (`auth`, `subscribe`, `unsubscribe`, `join`, `leave`, `broadcast`, `ping`) |

## Billing

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/v1/billing/plans` | Plans with their features and limits |
| `GET` | `/api/v1/billing/{col}/{id}` | Plan, limits and usage of a payer, for its members |
| `POST` | `/api/v1/billing/{col}/{id}/checkout`, `.../portal` | Get the URL of a Stripe page to subscribe, or to manage cards, invoices and canceling |
| `POST` | `/api/v1/billing/{col}/{id}/change` | Change the plan, option or seats |
| `POST` | `/api/v1/billing/{col}/{id}/sync` | Read the subscription from Stripe now |
| `POST` | `/api/v1/billing/{col}/{id}/usage` | Record metered usage; needs an admin, or an API key with `usage` on `_billing` |
| `POST` | `/api/v1/billing/webhook` | For the events of Stripe |

See [Billing with Stripe](../billing/).

## Admin Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/v1/admin/status` | Check whether initial admin setup is required |
| `POST` | `/api/v1/admin/setup` | Create first admin (requires one-time `setup_token` from stdout) |
| `POST` | `/api/v1/admin/login` | Admin login |
| `GET` / `POST` | `/api/v1/admin/collections` | List or create collections |
| `GET` / `PATCH` / `DELETE` | `/api/v1/admin/collections/{name}` | Read, update, rename or drop a collection |
| `GET` | `/api/v1/admin/collections/{name}/export` | Download all records (`format=json` or `csv`) |
| `POST` | `/api/v1/admin/collections/{name}/import` | Create records from JSON or CSV, all or none (`format`, `mode=upsert` to update existing ids) |
| `GET` | `/api/v1/admin/migrations` | Which migrations have run |
| `GET` / `PATCH` | `/api/v1/admin/settings` | Read settings, or update those in the body: CORS, mailer, OAuth providers, billing, channels, proxy, backups, retention |
| `GET` / `POST` / `DELETE` | `/api/v1/admin/api-keys` | Manage scoped API keys |
| `GET` / `POST` / `DELETE` | `/api/v1/admin/webhooks` | Manage HMAC-signed outbound webhooks |
| `GET` | `/api/v1/admin/webhook-deliveries` | Log of webhook deliveries (`webhook`, `status`, `limit`) |
| `POST` | `/api/v1/admin/webhook-deliveries/{id}/redeliver` | Send a delivery again |
| `GET` / `DELETE` | `/api/v1/admin/sessions` | Inspect and revoke active user/admin sessions |
| `GET` | `/api/v1/admin/logs` | Query structured request logs from `logs.emsql` |
| `GET` | `/api/v1/admin/billing` | Accounts of payers, and usage that Stripe refused |
| `POST` | `/api/v1/admin/billing/prices` | [Make prices in Stripe](../billing/#make-prices) and add them to a plan |
| `POST` | `/api/v1/admin/billing/live/preview`, `/api/v1/admin/billing/live` | See what [going live](../billing/#go-live) makes, or do it |
| `POST` | `/api/v1/admin/billing/check`, `.../sync` | Compare the prices of the plans with Stripe, or read all accounts again |
| `GET` | `/api/v1/metrics` | Prometheus metrics; needs an admin, or an API key with `view` on `_metrics` |
| `GET` / `POST` | `/api/v1/admin/backups` | List, create, download, or restore online `.zip` backups |
