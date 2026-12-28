+++
title = "Library Mode & Production Deploy"
weight = 5
summary = "Extend BafBase in Baf with custom hooks, routes, and cron jobs, and deploy with Auto-TLS and systemd."
+++

## Using BafBase as a Baf Library

The standalone `bafbase` binary is a thin wrapper around `github.com/bafbase/bafbase` and `github.com/bafbase/bafbase/admin`. Import them directly whenever you need custom server logic, record hooks, custom HTTP endpoints, or cron jobs:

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
		// trigger email, webhook, inventory sync, etc.
	})

	try app.router().get("/api/custom/ping", (w http.ResponseWriter, r *http.ServerRequest) void => {
		w.write_header(200)
		_, _ = w.write([]u8("pong"))
	})

	return task.scope(s => {
		app.start_background(s)
		return app.serve_graceful("127.0.0.1:8090")
	})
}
```

### Lifecycle Hooks & Cron

- Record hooks: `on_before_create`, `on_after_create`, `on_before_update`, `on_after_update`, `on_before_delete`, `on_after_delete`
- Cron jobs: `app.cron("cleanup", "0 3 * * *", () error => { ... })`, in UTC
- Migrations: `app.migration("1767225600_add_slug", up, down)`, where both are functions that take a `*bafbase.SchemaTx`; run them with `app.migrate_up()`
- Realtime: `app.broadcast(channel, event, payload)`
- Audit log: `app.audit(ev.auth, bafbase.AuditLog{action: "order.refund", target: id})`, if the [audit log](#audit-log) is on

## Deploying to a Linux VPS

### Automatic HTTPS (Let's Encrypt)

BafBase has built-in ACME Auto-TLS via `std/net/acme/autocert`, so you don't need Nginx or Caddy in front of it:

```sh
bafbase serve \
  --dir /var/lib/myapp \
  --tls-hosts myapp.example.com \
  --tls-email ops@example.com
```

### Behind a Reverse Proxy

If you do use a proxy, tell BafBase which header has the address of the client. Otherwise all clients share the address of the proxy, and its rate limit. The header is only used if you set it, because clients could send it themselves:

```json
PATCH /api/v1/admin/settings
{ "trusted_proxy": { "headers": ["X-Forwarded-For"] } }
```

Set `app_url` to the public address too. Emails, OAuth callbacks and passkeys depend on it. Have the proxy send `X-Forwarded-Proto`, so that cookies are `Secure`.

### Hardened `systemd` Unit

Create `/etc/systemd/system/myapp.service` so `bafbase` runs as an unprivileged user while still binding ports `:80` and `:443`:

```ini
[Unit]
Description=MyApp (BafBase)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=bafbase
Group=bafbase
WorkingDirectory=/srv/myapp
ExecStart=/usr/local/bin/bafbase serve --dir /var/lib/myapp --tls-hosts myapp.example.com --tls-email ops@example.com
Restart=on-failure
RestartSec=2s
LimitNOFILE=65536
AmbientCapabilities=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/myapp

[Install]
WantedBy=multi-user.target
```

Enable and start:

```sh
sudo useradd --system --no-create-home bafbase
sudo mkdir -p /var/lib/myapp && sudo chown bafbase:bafbase /var/lib/myapp
sudo systemctl daemon-reload
sudo systemctl enable --now myapp
sudo journalctl -u myapp -f
```

BafBase handles `SIGTERM` gracefully (draining HTTP connections and flushing `emsql` WAL) and writes structured logs to stdout for `journald`.

### Durability

By default, BafBase does not wait for the disk on every write. PocketBase and TrailBase do the same. What that means:

| What happens | Default | `--full-sync` |
| --- | --- | --- |
| BafBase crashes or is killed | Nothing is lost | Nothing is lost |
| Power loss, or the operating system crashes | The latest writes can be lost, even if clients got an answer | Nothing is lost |
| The database gets corrupted by any of these | No | No |

Use `--full-sync` if no confirmed write may get lost, for example with payments:

```sh
bafbase serve --full-sync
```

In a Baf program, set `full_sync: true` in `bafbase.Options`. Every write then waits for the disk, so single writes are much slower: see the [benchmarks](../benchmarks/). Writes that arrive at the same time share a wait, and so do the rows of a [batch](../api-reference/#transactional-batch-example).

BafBase up to v0.0.9 always worked like `--full-sync`.

### Online Backups & Restore

Create consistent online `.zip` snapshots (containing `data.emsql` via `emsql.backup()` plus `storage/`) from the Admin UI or `POST /api/v1/admin/backups`, and restore from a backup archive anytime without manual file copying. Downloads support `Range`, so a broken one can go on where it stopped.

To make them on a schedule, set a cron expression (UTC) and how many to keep. Backups made by hand are never deleted:

```json
PATCH /api/v1/admin/settings
{ "backups": { "cron": "0 3 * * *", "max_keep": 7 } }
```

They are in `backups/` of the data directory, on the same disk as the data. Copy them elsewhere, for example with `rsync`, since there is no upload to S3 yet.

## Audit Log

The audit log is off by default. When it is on, BafBase logs who changed collections, settings, API keys and the like, who signed in or failed to, and changes to records by admins, API keys and the server itself. Entries have the names of changed fields, but not their values. They are in `logs.emsql`, in the Admin UI, and at `/api/v1/admin/audit-logs`.

```json
PATCH /api/v1/admin/settings
{
  "audit": {
    "enabled": true,
    "record_events": "all",
    "auth_events": true,
    "exclude_collections": ["page_views"],
    "retention_days": 90
  }
}
```

Only `enabled` is needed. `record_events` is `none`, `admin` (default) or `all`, which includes changes by users. Each logged change writes one more row, which made batches of 20 creates about 13% slower in the benchmark. Set it to `none` to log only the rest.

## Webhook Deliveries

Every delivery is logged for as long as request logs, with its status and the answer. A delivery that fails is tried 3 times. After that you can send it again from the Admin UI. Those still waiting when the server stops are sent after the next start. A receiver can get one twice, so check the `X-BafBase-Delivery` header if that matters.

## Metrics

`GET /api/v1/metrics` has request counts and times, realtime connections, webhook results, backups and database sizes for Prometheus. Create an API key with the scope `_metrics` and the action `view`:

```yaml
scrape_configs:
  - job_name: bafbase
    metrics_path: /api/v1/metrics
    authorization: { credentials: bb_... }
    static_configs: [{ targets: ["127.0.0.1:8090"] }]
```
