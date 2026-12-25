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
- Auth hooks: `on_before_auth`, `on_after_auth`
- Cron jobs: `app.cron().add("0 3 * * *", fn() { ... })`

## Deploying to a Linux VPS

### Automatic HTTPS (Let's Encrypt)

BafBase has built-in ACME Auto-TLS via `std/net/acme/autocert`, so you don't need Nginx or Caddy in front of it:

```sh
bafbase serve \
  --dir /var/lib/myapp \
  --tls-hosts myapp.example.com \
  --tls-email ops@example.com
```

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

### Online Backups & Restore

Create consistent online `.zip` snapshots (containing `data.emsql` via `emsql.backup()` plus `storage/`) from the Admin UI or `POST /api/v1/admin/backups`, and restore from a backup archive anytime without manual file copying.
