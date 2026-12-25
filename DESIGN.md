# bafbase Design

A single-binary, pure-Baf Backend-as-a-Service built on `github.com/twharmon/emsql` and the Baf `0.0.24+` standard library.

`bafbase` runs out of the box as a standalone server (`bafbase serve`) with a bundled VanillaJS Admin UI — where an admin can log in, create collections, define access rules, manage records/files/users, and run a complete app without writing Baf code. Because the standalone binary is just a thin wrapper around the `bafbase` and `bafbase/admin` packages, apps that later need custom backend logic (webhooks, Stripe handlers, custom routes, hooks, cron jobs) can import `bafbase` directly in Baf without needing an embedded JS VM.

---

## 1. Core Principles

- **Single source of truth for schemas**: Collections live in `_collections` (created/edited through the Admin UI, Admin API, or migrations). No fighting between two competing schema definitions.
- **Standalone binary = thin wrapper around the library**:
  - `cmd/bafbase` boots `bafbase`, mounts `bafbase/admin` at `/_/`, and serves HTTP/HTTPS.
  - Custom Baf apps import `bafbase` (and optionally `bafbase/admin`) to add lifecycle hooks (`on_before_create`, `on_after_update`, ...), custom `std/net/http` routes, or cron jobs while keeping the exact same Admin UI and dynamic collections.
- **Minimal dependencies**: `github.com/twharmon/emsql`, `github.com/twharmon/valid` (if helpful), and Baf `std/` (`net/http`, `net/websocket`, `net/acme/autocert`, `net/smtp`, `image`, `embed`, `crypto/argon2`, `crypto/ed25519`, `uuid`, `archive/zip`, `compress/zstd`, `task`). No C dependencies, no external daemons (`tampdb` / `bredis` are not required for v1).
- **Clean modern API**: Not bound to PocketBase wire compatibility — uses `emsql` strict types natively, WebSockets for realtime, Argon2id + Ed25519 + revocable sessions, and RFC3339 timestamps.

---

## 2. Storage Architecture (`emsql`)

- **`data.emsql`**: System tables (`_collections`, `_migrations`, `_admins`, `_sessions`, `_api_keys`, `_settings`, `_webhooks`), user collections, and junction tables.
- **`logs.emsql`**: Separate `emsql` database for HTTP request & audit logs so log writes never contend with the app data writer lock. Automatic retention pruning via cron.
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
- **Saved Queries (Views)**: Read-only named parameterized SQL queries with access rules (avoids needing `CREATE VIEW` in `emsql`).
- **Schema changes**: Transactional DDL via `emsql`; explicit table-rebuild path when a column type changes.

---

## 3. HTTP API (`/api/v1`)

- **Records**:
  - `GET    /api/v1/c/{col}` — list with `filter`, `sort`, `limit`, `cursor` (keyset) or `page`/`per_page`, `expand`, `fields`
  - `GET    /api/v1/c/{col}/{id}` — fetch single record (`expand`, `fields`)
  - `POST   /api/v1/c/{col}` — create (JSON or `multipart/form-data` with files)
  - `PATCH  /api/v1/c/{col}/{id}` — partial update
  - `DELETE /api/v1/c/{col}/{id}` — delete
- **Batch**: `POST /api/v1/batch` — multiple record operations atomically inside one `emsql` write transaction.
- **Auth**:
  - `POST /api/v1/auth/{col}/login` (password -> Ed25519 access token + revocable refresh session)
  - `POST /api/v1/auth/{col}/refresh`
  - `POST /api/v1/auth/{col}/logout` / `logout-all`
  - `POST /api/v1/auth/{col}/oauth/{provider}` & callback
  - `POST /api/v1/auth/{col}/verify` / `password-reset`
- **Admin API**: `/api/v1/admin/...` (collections CRUD, schema migrations, saved queries, logs query, backup create/download/restore, settings, API keys, webhooks).
- **Files**: `GET /api/v1/files/{col}/{record_id}/{filename}` — supports `ETag`, `Range`, auth check or signed file token, and **on-the-fly cached image thumbnails** (`?thumb=200x200`, `?thumb=200x200f` fit, `?thumb=200x200c` cover, EXIF upright via `std/image` + `image/jpeg` + `image/png`).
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
  - Short-lived stateless access tokens signed with **Ed25519** (`std/crypto/ed25519`).
  - Long-lived **revocable refresh sessions** in `_sessions` (hashed token, expiry, user-agent/IP) enabling per-device logout.
  - Accepted via `Authorization: Bearer <token>` OR `HttpOnly; SameSite=Lax; Secure` cookies (with Origin/CSRF checks in cookie mode).
- **Scoped API keys**: SHA-256 hashed, prefix-identifiable (`bb_...`), expiry, per-collection action scopes.
- **Rate limiting**: In-memory sharded token bucket middleware (stricter defaults on auth endpoints).

---

## 5. Realtime over WebSockets (`/api/v1/ws`)

Single bidirectional WebSocket connection via `std/net/websocket`:

- **Auth**: On upgrade (Bearer header / cookie) or via an `auth` frame.
- **Protocol (JSON frames)**:
  - Client -> Server: `auth`, `subscribe { id, collection, record_id?, filter? }`, `unsubscribe { id }`.
  - Server -> Client: `subscribed`, `event { sub_id, action: "create"|"update"|"delete", collection, record }`, `error`.
- **Rule enforcement**: Every event is evaluated against the subscriber's auth context, collection `view`/`list` rule, and subscription filter before sending.
- **Backpressure**: Bounded per-connection outbound queues + ping/pong heartbeats; slow consumers are dropped cleanly so commits never stall.

---

## 6. Files, Mailer, Ops & Extensibility

- **Storage**: Pluggable `Storage` interface with local filesystem (atomic writes, MIME sniffing via `std/image.sniff` / MIME detection, `ETag`/`Range`, cached thumbnails via `std/image`) and S3-compatible object storage (SigV4 over `std/net/http`).
- **Mailer**: Pluggable `Mailer` interface with built-in **`std/net/smtp`** (STARTTLS/SMTPS), HTTP provider adapter (Resend/Postmark style), and `std/html/template` email templates.
- **Backups**: Online consistent backups via `emsql`'s `db.backup()` bundled with storage files into `.zip` (`std/archive/zip`) or `.tar.zst` (`std/archive/tar` + `std/compress/zstd`).
- **Auto-TLS**: Let's Encrypt via `std/net/acme/autocert`.
- **Library hooks, Cron & Webhooks**:
  - Baf library hooks (`on_before_create`, `on_after_create`, `on_before_update`, `on_after_update`, `on_before_delete`, `on_after_delete`) + custom `std/net/http` routes on `app.router()`.
  - Cron scheduler (`std/task` + `std/time`) and outbound HMAC-signed HTTP webhooks with retries.

---

## 7. Bundled VanillaJS Admin UI (`bafbase/admin`)

- **Zero-framework VanillaJS + CSS SPA** embedded directly into the binary using Baf `0.0.24`'s **`embed.dir("ui")`** (`embed.FS`), with `--dev-ui <dir>` optional override for instant live edits.
- **Screens**:
  - First-run admin setup & login
  - Collections & schema editor (fields, constraints, indexes, access rules)
  - Record explorer (table, filter bar, sort, create/edit drawer, relation picker, file upload & image preview)
  - Live WebSocket event stream inspector
  - Request & audit logs viewer (`logs.emsql`)
  - Backups, API keys, webhooks & settings

---

## 8. Explicitly Deferred (Post-v1)

- Embedded JS runtime (Goja) — replaced by Baf library hooks + outbound webhooks
- Full-text search (FTS) — wait for `emsql` FTS support
- `geoPoint` / rich-text HTML sanitizer field types
- OTP / MFA (straightforward v1.1 addition on top of `_sessions`)

---

## 9. Milestones

1. **M1 — Core Engine & Dynamic CRUD**: Project setup (`baf.toml` with `emsql`), schema manager (`_collections`, transactional DDL, junction tables), UUIDv7, record CRUD, filter/sort/pagination/expand, rule evaluator, tests.
2. **M2 — Auth, Sessions, API Keys & Batch**: `_admins`, auth collections, Argon2id, Ed25519 access JWT + revocable `_sessions`, cookies + Bearer, scoped API keys, `/api/v1/batch`, rate limiter.
3. **M3 — Library Hooks, Custom Routes, Cron & Webhooks**: Public `App` library API (`on_before_*`/`on_after_*`, custom routes, cron scheduler, outbound HMAC webhooks).
4. **M4 — Realtime WebSockets**: `/api/v1/ws` hub, rule-filtered event fanout, heartbeats & slow-consumer eviction.
5. **M5 — Files + Thumbnails, Mailer, Logs, Backups & Auto-TLS**: Local + S3 storage, `std/image` thumbnails, `logs.emsql`, `std/net/smtp` + HTTP mailer + HTML templates, `db.backup()` archives, ACME auto-TLS.
6. **M6 — Bundled VanillaJS Admin UI (`bafbase/admin`)**: Embedded via `embed.dir("ui")`, full Admin SPA mounted in `bafbase/admin` and `cmd/bafbase`.
