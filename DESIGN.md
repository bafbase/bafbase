# bafbase Design

A single-binary, pure-Baf Backend-as-a-Service built on `github.com/twharmon/emsql` and the Baf `0.0.24+` standard library.

`bafbase` runs out of the box as a standalone server (`bafbase serve`) with a bundled VanillaJS Admin UI — where an admin can log in, create collections, define access rules, manage records/files/users, and run a complete app without writing Baf code. Because the standalone binary is just a thin wrapper around the `bafbase` and `bafbase/admin` packages, apps that later need custom backend logic (custom routes, hooks, cron jobs) can import `bafbase` directly in Baf without needing an embedded JS VM.

---

## 1. Core Principles

- **Single source of truth for schemas**: Collections live in `_collections` (created/edited through the Admin UI, Admin API, or migrations). No fighting between two competing schema definitions.
- **Standalone binary = thin wrapper around the library**:
  - `cmd/bafbase` boots `bafbase`, mounts `bafbase/admin` at `/_/`, and serves HTTP/HTTPS.
  - Custom Baf apps import `bafbase` (and optionally `bafbase/admin`) to add lifecycle hooks (`on_before_create`, `on_after_update`, ...), custom `std/net/http` routes, or cron jobs while keeping the exact same Admin UI and dynamic collections.
- **Minimal dependencies**: `github.com/twharmon/emsql`, `github.com/twharmon/valid` (if helpful), and Baf `std/` (`net/http`, `net/websocket`, `net/acme/autocert`, `net/smtp`, `image`, `embed`, `crypto/argon2`, `crypto/ed25519`, `uuid`, `archive/zip`, `compress/zstd`, `task`). No C dependencies, no external daemons (`tampdb` / `bredis` are not required for v1).
- **No backwards compatibility yet**: While `bafbase` is in development, any release can change or remove APIs, settings and database formats. Do not write upgrade migrations, fallbacks or deprecations for older versions: change the original code, and start with a new data directory if the old one no longer opens.
- **Clean modern API**: Not bound to PocketBase wire compatibility — uses `emsql` strict types natively, WebSockets for realtime, Argon2id + Ed25519 + revocable sessions, and RFC3339 timestamps.

---

## 2. Storage Architecture (`emsql`)

- **`data.emsql`**: System tables (`_collections`, `_migrations`, `_admins`, `_sessions`, `_action_tokens`, `_passkeys`, `_api_keys`, `_settings`, `_webhooks`, `_billing_accounts`, `_billing_usage`, `_billing_batches`), user collections, junction tables, and a `_search_{collection}` word table for collections with searchable fields.
- **`logs.emsql`**: Separate `emsql` database for HTTP request logs & webhook deliveries so log writes never contend with the app data writer lock. Automatic retention pruning via cron.
- **Durability**: `data.emsql` commits with `SyncMode.normal`, as PocketBase and TrailBase do, or with `.full` if `Options.full_sync` (`--full-sync`) is set.
- **Strict SQL types**:

  | Field Type | `emsql` Column | Wire JSON | Notes |
  |---|---|---|---|
  | `text`, `email`, `url` | `TEXT` | string | Validated length / format / regexp |
  | `int` | `INTEGER` | number (i64) | Min / max bounds |
  | `float` | `REAL` | number (f64) | Finite only (`emsql` rejects NaN/Inf) |
  | `bool` | `BOOLEAN` | boolean | Native boolean, not `0`/`1` |
  | `datetime` | `TIMESTAMP` | RFC3339 string | UTC nanoseconds in DB |
  | `json` | `TEXT` | any JSON value | Validated on write |
  | `select` (single) | `TEXT` | string | `CHECK` constraint against allowed values |
  | `select` (multi) | Junction table | string[] | Indexed child table (no `json_each` needed) |
  | `relation` (single) | `TEXT` | string (id) | `FOREIGN KEY REFERENCES target(id)` with `CASCADE` / `SET NULL` / `RESTRICT` |
  | `relation` (multi) | Junction table | string[] (ids) | Composite PK + real FKs on both sides |
  | `file` (single/multi) | `TEXT` / junction | string / string[] | Stored filenames; MIME & size validated |
  | `password` | `TEXT` | write-only | Argon2id hash, never serialized in responses |

- **Primary keys & timestamps**:
  - `id TEXT PRIMARY KEY` defaulting to **UUIDv7** (`std/uuid`, time-sortable & B-tree friendly; configurable per collection).
  - `created_at TIMESTAMP NOT NULL`, `updated_at TIMESTAMP NOT NULL` managed automatically.
- **Saved Queries (Views)**: Collections of kind `view` with a `SELECT` statement and `list`/`view` rules. Used as a subquery (avoids needing `CREATE VIEW` in `emsql`).
- **Schema changes**: Transactional DDL via `emsql`; explicit table-rebuild path when a column type changes. All go through `SchemaTx`, which the Admin API, migration files and Baf migrations share.
- **Migrations**: JSON files with `up`/`down` steps, or Baf functions. The Admin API writes one for each change if the migrations folder exists.

---

## 3. HTTP API (`/api/v1`)

- **Records**:
  - `GET    /api/v1/c/{col}` — list with `filter`, `search`, `sort`, `cursor` (keyset) or `page`, `per_page`, `expand`, `fields`
  - `GET    /api/v1/c/{col}/aggregate` — `count`/`sum`/`avg`/`min`/`max` with `group_by`
  - `PUT    /api/v1/c/{col}` — upsert by `id`
  - `GET    /api/v1/c/{col}/{id}` — fetch single record (`expand`, `fields`)
  - `POST   /api/v1/c/{col}` — create (JSON or `multipart/form-data` with files)
  - `PATCH  /api/v1/c/{col}/{id}` — partial update
  - `DELETE /api/v1/c/{col}/{id}` — delete
- **Batch**: `POST /api/v1/batch` — multiple record operations atomically inside one `emsql` write transaction.
- **Auth**:
  - `POST /api/v1/auth/{col}/login` (password -> Ed25519 access token + revocable refresh session)
  - `POST /api/v1/auth/{col}/request-otp` / `login-with-otp`
  - `POST /api/v1/auth/{col}/passkeys/{register,login}/{begin,finish}`
  - `GET  /api/v1/auth/{col}/oauth/{provider}` & callback
  - `POST /api/v1/auth/{col}/request-*` / `confirm-*` for `verification`, `password-reset`, `email-change`
  - `POST /api/v1/auth/{col}/impersonate/{id}`
  - `POST /api/v1/auth/refresh` / `logout` / `logout-all`, `GET /api/v1/auth/me`
- **Admin API**: `/api/v1/admin/...` (collections CRUD, record import/export, migration status, request logs, backup create/download/restore, settings, API keys, webhooks & deliveries). `GET /api/v1/metrics` for Prometheus.
- **Files**: `GET /api/v1/files/{col}/{record_id}/{filename}` — supports `ETag`, `Range`, auth check or signed file token, and **on-the-fly cached image thumbnails** (`?thumb=200x200`, `?thumb=200x200f` fit, `?thumb=200x200c` cover, EXIF upright via `std/image` + `image/jpeg` + `image/png`).
- **Billing**: `/api/v1/billing/{col}/{id}` with `checkout`, `change`, `portal`, `sync` and `usage`; `GET /api/v1/billing/plans`; `POST /api/v1/billing/webhook` for Stripe.
- **Errors**: Uniform JSON envelope:
  ```json
  {
    "error": {
      "code": "validation_failed",
      "message": "Record validation failed",
      "fields": { "title": "must be at least 1 character" }
    }
  }
  ```

### Filter & Access Rule Engine
- Expression syntax: `=`, `!=`, `<`, `<=`, `>`, `>=`, `~` (`ILIKE`), `!~`, `in`, `&&`, `||`, `!`, `()`, relation dot-paths (`author.role = 'admin'`), and context variables (`@auth.id`, `@auth.<field>`, `@now`, `@body.<field>`).
- Compiles strictly to parameterized `emsql` SQL (zero string interpolation of user values) with parsed AST cached per collection revision.
- Per-collection rules: `list`, `view`, `create`, `update`, `delete` (`nil` = admin only, `""` = public, or expression).

---

## 4. Authentication & Security

- **Password hashing**: `std/crypto/argon2` (Argon2id).
- **Tokens & sessions**:
  - Short-lived access tokens signed with **Ed25519** (`std/crypto/ed25519`), valid as long as their session exists.
  - Long-lived **revocable refresh sessions** in `_sessions` (hashed token, expiry, user-agent/IP) enabling per-device logout.
  - Accepted via `Authorization: Bearer <token>` OR `HttpOnly; SameSite=Lax; Secure` cookies (with Origin/CSRF checks in cookie mode).
- **Other ways to sign in**: One-time codes, passkeys (WebAuthn without attestation, user verification required) and OAuth. All end in `finish_sign_in`, which asks for a second method if the collection wants MFA.
- **Scoped API keys**: SHA-256 hashed, prefix-identifiable (`bb_...`), expiry, per-collection action scopes.
- **Rate limiting**: In-memory sharded token bucket middleware (stricter defaults on auth endpoints).

---

## 5. Realtime over WebSockets (`/api/v1/ws`)

Single bidirectional WebSocket connection via `std/net/websocket`:

- **Auth**: On upgrade (Bearer header / cookie) or via an `auth` frame.
- **Protocol (JSON frames)**:
  - Client -> Server: `auth`, `subscribe { id, collection, record_id?, filter?, since? }`, `unsubscribe { id }`, `join { channel, presence? }`, `leave { channel }`, `broadcast { channel, event, payload }`.
  - Server -> Client: `subscribed`, `event { sub_id, action: "create"|"update"|"delete", collection, record, cursor }`, `resync`, `joined`, `presence`, `broadcast`, `error`.
- **Rule enforcement**: Every event is evaluated against the subscriber's auth context, collection `view`/`list` rule, and subscription filter before sending.
- **Replay**: The hub keeps the last events in memory as ids. `since` replays those a client missed with their present state, or answers `resync`.
- **Channels**: In-memory broadcast and presence, closed unless a channel rule in the settings opens them.
- **Backpressure**: Bounded per-connection outbound queues + ping/pong heartbeats; slow consumers are dropped cleanly so commits never stall.

---

## 6. Files, Mailer, Ops & Extensibility

- **Storage**: Pluggable `Storage` interface with local filesystem (atomic writes, MIME sniffing via `std/image.sniff` / MIME detection, `ETag`/`Range`, cached thumbnails via `std/image`); S3-compatible object storage is not there yet.
- **Mailer**: Pluggable `Mailer` interface with built-in **`std/net/smtp`** (STARTTLS/SMTPS), HTTP provider adapter (Resend/Postmark style), and `std/html/template` email templates.
- **Backups**: Online consistent backups via `emsql`'s `db.backup()` bundled with storage files into `.zip` (`std/archive/zip`) or `.tar.zst` (`std/archive/tar` + `std/compress/zstd`).
- **Auto-TLS**: Let's Encrypt via `std/net/acme/autocert`.
- **Library hooks, Cron & Webhooks**:
  - Baf library hooks (`on_before_create`, `on_after_create`, `on_before_update`, `on_after_update`, `on_before_delete`, `on_after_delete`) + custom `std/net/http` routes on `app.router()`.
  - Cron scheduler (`std/task` + `std/time`) and outbound HMAC-signed HTTP webhooks with retries, a delivery log and manual redelivery.

---

## 7. Billing

Stripe is the source of truth for money, and the settings for what a plan means. `_billing_accounts` holds the state of each payer, which is a record of any collection that the settings name.

- **Plans in the settings, not from Stripe Entitlements**: Features, limits and counts change together with the app, rules compile them into SQL, and tests need no Stripe account.
- **Prices from the Admin UI**: Everything is checked before the first request. A price comes with its product in one request, and if a later one fails, those made so far are archived. Prices in Stripe never change, so another amount is another option.
- **Going live**: Prices are read from test mode, made again in live mode, and then the keys and ids change in one write. Whatever cannot be copied exactly stops it. The settings hold one mode only, so that nobody has to ask which one is in use.
- **Two scopes in rules**: `rel._billing.*` is about the payer that owns a record, `@billing.*` about what the caller has through any payer. Both compile to subqueries, so they are as fresh as the transaction. They are not for client filters.
- **Events are only hints**: A signed event marks an account as pending in `data.emsql`. The worker then reads the subscriptions from Stripe, so order and duplicates do not matter. A daily check finds lost events.
- **Seats**: Changes of the counted collection mark the payer as pending, and the worker sets the quantity in Stripe. An hourly check finds what has no events, such as cascades.
- **Metered usage**: Stored in the transaction of the work, added up per hour into batches with a stable id, which Stripe counts once. A batch whose outcome stays unknown for a day fails, since billing too little is better than billing twice.
- **No network in write transactions**: All requests to Stripe happen outside of them.
- **Deleting**: A payer with a live subscription cannot be deleted, also not by a cascade.

---

## 8. Bundled VanillaJS Admin UI (`bafbase/admin`)

- **Zero-framework VanillaJS + CSS SPA** embedded directly into the binary using Baf `0.0.24`'s **`embed.dir("ui")`** (`embed.FS`), with `--dev-ui <dir>` optional override for instant live edits.
- **Screens**:
  - First-run admin setup & login
  - Collections & schema editor (fields, constraints, indexes, access rules)
  - Record explorer (table, filter bar, sort, create/edit drawer, relation picker, file upload & image preview)
  - Live WebSocket event stream inspector
  - Request logs viewer (`logs.emsql`)
  - Billing: plans, payers, accounts and refused usage
  - Backups, API keys, webhooks & settings

---

## 9. Explicitly Deferred (Post-v1)

- Embedded JS runtime (Goja) — replaced by Baf library hooks + outbound webhooks
- Native full-text search — wait for `emsql` FTS support; until then `?search=` uses word tables
- S3 storage and off-site backups
- Custom email templates and client SDKs
- `geoPoint` / rich-text HTML sanitizer field types

---

## 10. Milestones

1. **M1 — Core Engine & Dynamic CRUD**: Project setup (`baf.toml` with `emsql`), schema manager (`_collections`, transactional DDL, junction tables), UUIDv7, record CRUD, filter/sort/pagination/expand, rule evaluator, tests.
2. **M2 — Auth, Sessions, API Keys & Batch**: `_admins`, auth collections, Argon2id, Ed25519 access JWT + revocable `_sessions`, cookies + Bearer, scoped API keys, `/api/v1/batch`, rate limiter.
3. **M3 — Library Hooks, Custom Routes, Cron & Webhooks**: Public `App` library API (`on_before_*`/`on_after_*`, custom routes, cron scheduler, outbound HMAC webhooks).
4. **M4 — Realtime WebSockets**: `/api/v1/ws` hub, rule-filtered event fanout, heartbeats & slow-consumer eviction.
5. **M5 — Files + Thumbnails, Mailer, Logs, Backups & Auto-TLS**: Local storage, `std/image` thumbnails, `logs.emsql`, `std/net/smtp` + HTTP mailer + HTML templates, `db.backup()` archives, ACME auto-TLS.
6. **M6 — Bundled VanillaJS Admin UI (`bafbase/admin`)**: Embedded via `embed.dir("ui")`, full Admin SPA mounted in `bafbase/admin` and `cmd/bafbase`.
