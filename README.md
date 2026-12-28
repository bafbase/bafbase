# bafbase

A single-binary, pure-Baf Backend-as-a-Service built on [`emsql`](https://github.com/twharmon/emsql) and the Baf `0.0.25+` standard library.

- **Single binary + embedded SQL (`emsql`)**: Zero external daemons, zero C dependencies. Separate `data.emsql` and `logs.emsql` databases.
- **Bundled VanillaJS Admin UI (`/_/`)**: Embedded directly into the binary via `embed.dir("ui")` — log in, create collections, define access rules, browse/edit records, upload files, stream live WebSocket events, inspect logs, manage API keys/webhooks, and download online backups.
- **Dynamic collections & strict SQL types**: Transactional DDL with native `TEXT`, `INTEGER`, `REAL`, `BOOLEAN`, `TIMESTAMP`, `JSON`, `CHECK` constraints, enforced `FOREIGN KEY` constraints (`RESTRICT`/`CASCADE`/`SET NULL`), and managed junction tables for multi-value fields.
- **Migrations & views**: Versioned schema changes (`bafbase migrate`), written for you by the Admin UI, and saved queries as read-only collections with their own rules.
- **Filter & Access Rule engine**: Parameterized SQL compiler supporting `=`, `!=`, `<`, `<=`, `>`, `>=`, `~` (`ILIKE`), `!~`, `in`, `&&`, `||`, `!`, relation dot-paths (`author.role = 'admin'`), back-relations (`comments_via_post.id != ''`), and `@auth.*` / `@body.*` / `@now`. Plus aggregates, cursors and full-text search.
- **Modern Auth**: Argon2id passwords, Ed25519 access JWTs, revocable rotating refresh sessions (Bearer & `HttpOnly` cookies with CSRF checks), email verification, email change & password reset flows, one-time codes, passkeys, MFA, admin impersonation, OAuth2/OIDC (PKCE `S256` with GitHub/Google/Discord/generic OIDC), and scoped API keys (`bb_...`).
- **Realtime over WebSockets (`/api/v1/ws`)**: Single bidirectional WebSocket with live auth, rule-filtered subscriptions, replay after a reconnect, broadcast channels with presence, heartbeats, and slow-consumer eviction.
- **Billing with Stripe**: Subscriptions for users, organizations or both, with flat, tiered, per-seat and metered prices. Access rules know the plan, its features and limits (`org._billing.features ?= 'export'`), and seats follow the members.
- **Batteries included**: Transactional `/api/v1/batch`, configurable CORS middleware, sharded token-bucket rate limiting, multipart file uploads with cached `std/image` thumbnails (`?thumb=200x200`), short-lived signed file tokens (`?token=...`) & automatic orphan file cleanup, `std/net/smtp` + HTTP mailer, cron scheduler, HMAC-signed outbound webhooks with a delivery log, scheduled `.zip` backups & restore (`emsql.backup()`), Prometheus metrics, CSV/JSON import & export, graceful `SIGINT`/`SIGTERM` shutdown, and Let's Encrypt Auto-TLS (`std/net/acme/autocert`).

## Quick Start (Standalone Binary)

Install the latest prebuilt Linux binary (`x86_64` / `aarch64`):

```sh
curl -fsSL https://bafbase.github.io/bafbase/install.sh | sh
bafbase serve
```

Or build from source with [Baf](https://baflang.dev):

```sh
baf build ./cmd/bafbase --optimized --strip -o bafbase
./bafbase serve
```

Full documentation is available at **[bafbase.github.io/bafbase](https://bafbase.github.io/bafbase)**.

On first launch (when no admin exists yet), `bafbase` prints a **one-time setup link** to stdout:

```
First-run Admin Setup (one-time link): http://127.0.0.1:8090/_/?setup_token=...
```

Open that link (or paste the token at `http://127.0.0.1:8090/_/`) to create your first admin account. For headless/CI setups, provision an admin via CLI before starting the server:

```sh
./bafbase admin upsert admin@example.com supersecret123 --dir ./bb_data
```

### Zero-Flag Project Convention

When run inside an app directory, `bafbase serve` automatically detects:
- **`./schema.json`** — idempotently creates any missing collections on startup (override with `--schema <path>`).
- **`./public/`** — serves your static SPA at `/` with SPA fallback (override with `--public <dir>`).

See [`example/`](example/) for a complete zero-backend-code example app (**BafRecipes**) using this convention.

### Flags

| Flag | Default | Description |
|---|---|---|
| `--addr` | `127.0.0.1:8090` | HTTP listen address |
| `--dir` | `./bb_data` | Data directory (`data.emsql`, `logs.emsql`, `storage/`, `backups/`, `certs/`) |
| `--schema` | `./schema.json` *(if present)* | Schema JSON file to apply idempotently on startup |
| `--migrations` | `./bb_migrations` *(if present)* | Folder of migration files |
| `--no-automigrate` | `false` | Do not write changes in the Admin UI to the migrations folder |
| `--public` | `./public` *(if present)* | Serve static frontend files from a directory at `/` |
| `--dev-ui` | *(embedded)* | Serve Admin UI files directly from a directory on disk |
| `--tls-hosts` | *(none)* | Comma-separated hostnames to enable automatic Let's Encrypt TLS on `:80`/`:443` |
| `--tls-email` | *(none)* | Contact email for Let's Encrypt ACME registration |
| `--full-sync` | `false` | Have every write on the disk before answering it, which is slower. See [Durability](docs/content/guide/library-and-deploy.md#durability) |
| `--no-ratelimit` | `false` | Disable built-in rate limiting (useful for benchmarking) |

### Subcommands

- `bafbase serve [flags]` — start the HTTP/WebSocket server (default command)
- `bafbase admin upsert <email> <password> [--dir <dir>]` — create or reset an admin account locally without a setup token
- `bafbase migrate up | down [n] | status | create <name> | collections | history-sync` — run and write schema migrations

## Library Usage (Custom Hooks, Routes & Cron)

The standalone binary is just a thin wrapper around `github.com/bafbase/bafbase` and `github.com/bafbase/bafbase/admin`:

```baf
import (
	"github.com/bafbase/bafbase"
	"github.com/bafbase/bafbase/admin"
	"net/http"
	"task"
)

fn main() error {
	app := try bafbase.open("./bb_data")
	defer app.close()

	try admin.mount(app, "/_/")

	app.on_after_create("orders", (ev *bafbase.RecordEvent) void => {
		// send email, notify service, etc.
	})

	try app.router().get("/api/custom/ping", (w http.ResponseWriter, r *http.ServerRequest) void => {
		w.write_header(200)
		_, _ = w.write([]u8("pong"))
	})

	return task.scope(s => {
		app.start_background(s)
		return app.serve("127.0.0.1:8090")
	})
}
```

## Tests

```sh
baf test
```

See [DESIGN.md](DESIGN.md) for architecture details and [BAF_GAPS.md](BAF_GAPS.md) for any Baf compiler/stdlib friction encountered during development.
