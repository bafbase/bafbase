# bafbase

A single-binary, pure-Baf Backend-as-a-Service built on [`emsql`](https://github.com/twharmon/emsql) and the Baf `0.0.24+` standard library.

- **Single binary + embedded SQL (`emsql`)**: Zero external daemons, zero C dependencies. Separate `data.emsql` and `logs.emsql` databases.
- **Bundled VanillaJS Admin UI (`/_/`)**: Embedded directly into the binary via `embed.dir("ui")` — log in, create collections, define access rules, browse/edit records, upload files, stream live WebSocket events, inspect logs, manage API keys/webhooks, and download online backups.
- **Dynamic collections & strict SQL types**: Transactional DDL with native `TEXT`, `INTEGER`, `REAL`, `BOOLEAN`, `TIMESTAMP`, `JSON`, `CHECK` constraints, enforced `FOREIGN KEY` constraints (`RESTRICT`/`CASCADE`/`SET NULL`), and managed junction tables for multi-value fields.
- **Filter & Access Rule engine**: Parameterized SQL compiler supporting `=`, `!=`, `<`, `<=`, `>`, `>=`, `~` (`ILIKE`), `!~`, `in`, `&&`, `||`, `!`, relation dot-paths (`author.role = 'admin'`), and `@auth.*` / `@body.*` / `@now`.
- **Modern Auth**: Argon2id passwords, Ed25519 access JWTs, revocable rotating refresh sessions (Bearer & `HttpOnly` cookies with CSRF checks), email verification & password reset flows, OAuth2/OIDC (PKCE `S256` with GitHub/Google/Discord/generic OIDC), and scoped API keys (`bb_...`).
- **Realtime over WebSockets (`/api/v1/ws`)**: Single bidirectional WebSocket with live auth, rule-filtered subscriptions, heartbeats, and slow-consumer eviction.
- **Batteries included**: Transactional `/api/v1/batch`, configurable CORS middleware, sharded token-bucket rate limiting, multipart file uploads with cached `std/image` thumbnails (`?thumb=200x200`), short-lived signed file tokens (`?token=...`) & automatic orphan file cleanup, `std/net/smtp` + HTTP mailer, cron scheduler, HMAC-signed outbound webhooks, online `.zip` backup & restore (`emsql.backup()`), graceful `SIGINT`/`SIGTERM` shutdown, and Let's Encrypt Auto-TLS (`std/net/acme/autocert`).

## Quick Start (Standalone Binary)

```sh
baf build ./cmd/bafbase -o bafbase
./bafbase serve --dir ./bb_data --addr 127.0.0.1:8090
```

Open `http://127.0.0.1:8090/_/` to create your first admin account and start building collections.

### Flags

| Flag | Default | Description |
|---|---|---|
| `--addr` | `127.0.0.1:8090` | HTTP listen address |
| `--dir` | `./bb_data` | Data directory (`data.emsql`, `logs.emsql`, `storage/`, `backups/`, `certs/`) |
| `--dev-ui` | *(embedded)* | Serve Admin UI files directly from a directory on disk |
| `--public` | *(none)* | Serve static frontend files from a directory at `/` |
| `--tls-hosts` | *(none)* | Comma-separated hostnames to enable automatic Let's Encrypt TLS on `:80`/`:443` |
| `--tls-email` | *(none)* | Contact email for Let's Encrypt ACME registration |
| `--no-ratelimit` | `false` | Disable built-in rate limiting (useful for benchmarking) |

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
