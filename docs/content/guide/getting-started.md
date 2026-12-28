+++
title = "Getting Started"
weight = 1
summary = "Install BafBase, launch your first server, complete one-time admin setup, and serve a zero-backend app."
+++

## Install

Install the latest prebuilt Linux binary (`x86_64` or `aarch64`) to `~/.local/bin/bafbase`:

```sh
curl -fsSL https://bafbase.github.io/bafbase/install.sh | sh
```

Check the installed version:

```sh
bafbase version
```

To build from source with [Baf](https://baflang.dev):

```sh
git clone https://github.com/bafbase/bafbase.git
cd bafbase
baf build ./cmd/bafbase --optimized --strip -o bafbase
```

## Start the Server

```sh
bafbase serve
```

On first boot (when no admin account exists yet), BafBase prints a **one-time setup link** to stdout:

```text
bafbase listening on http://127.0.0.1:8090 (data: ./bb_data)
Admin UI: http://127.0.0.1:8090/_/

First-run Admin Setup (one-time link):
  http://127.0.0.1:8090/_/?setup_token=...
```

Open that link in your browser (or paste the token at `/_/`) to create the first admin account. The token is checked in constant time and wiped from memory the instant setup finishes.

### Headless / CI Admin Provisioning

For scripts, Dockerfiles, or password resets without a setup token:

```sh
bafbase admin upsert admin@example.com supersecret123 --dir ./bb_data
```

## Zero-Flag Project Convention

When you run `bafbase serve` inside an app directory, it automatically checks for:

- **`./schema.json`** — creates any missing collections idempotently on boot (resolving relation dependencies automatically).
- **`./bb_migrations/`** — runs [migrations](../collections-and-rules/#migrations) that have not run yet, and gets a file for every schema change in the Admin UI.
- **`./public/`** — serves your static SPA at `/` with SPA fallback.

```text
my-app/
├── schema.json      # Auto-applied on startup
├── bb_migrations/   # Optional: schema changes, to commit
├── public/          # Auto-served at /
│   ├── index.html
│   └── app.js
└── bb_data/         # Created automatically (data.emsql, logs.emsql, storage/, backups/)
```

Try the included **BafRecipes** example in the repository:

```sh
cd example
bafbase serve
# Optional: seed sample recipes & reviews in another terminal
./setup.sh
```

## CLI Reference

| Command / Flag | Default | Description |
| --- | --- | --- |
| `bafbase serve` | *(default)* | Start HTTP & WebSocket server |
| `bafbase admin upsert <email> <pass>` | — | Create or update an admin account locally |
| `bafbase migrate <command>` | — | Run, undo, list or write [migrations](../collections-and-rules/#migrations) |
| `bafbase version` | — | Print BafBase version |
| `--addr <host:port>` | `127.0.0.1:8090` | HTTP listen address |
| `--dir <path>` | `./bb_data` | Data directory (`data.emsql`, `logs.emsql`, `storage/`, `backups/`, `certs/`) |
| `--schema <path>` | `./schema.json` *(if present)* | Schema JSON file to apply on startup |
| `--migrations <dir>` | `./bb_migrations` *(if present)* | Folder of migration files |
| `--no-automigrate` | `false` | Do not write changes in the Admin UI to the migrations folder |
| `--public <dir>` | `./public` *(if present)* | Static frontend directory served at `/` |
| `--dev-ui <dir>` | *(embedded)* | Serve Admin UI files from disk instead of embedded bundle |
| `--tls-hosts <h1,h2>` | *(none)* | Comma-separated hostnames for Let's Encrypt Auto-TLS (`:80`/`:443`) |
| `--tls-email <email>` | *(none)* | Contact email for ACME registration |
| `--full-sync` | `false` | Have every write on the disk before answering it, which is slower. See [Durability](../library-and-deploy/#durability) |
| `--no-ratelimit` | `false` | Disable built-in rate limiting |
