+++
title = "BafBase"
description = "Single-binary, pure-Baf Backend-as-a-Service with embedded SQL, WebSockets, Auth, and Admin UI."
+++

## Everything Built In, Zero Daemons

- **Zero-flag project convention:** Put `schema.json` and `public/` in a directory and run `bafbase serve` — collections are applied idempotently and your SPA is served at `/`.
- **Safe first-run Admin UI (`/_/`):** Embedded directly inside the binary; on first boot, BafBase prints a one-time setup link to stdout so nobody can hijack an uninitialized instance.
- **Modern Auth & Security:** Argon2id password hashing, Ed25519 access JWTs, revocable rotating refresh sessions, OAuth2/OIDC (PKCE `S256`), one-time codes, passkeys, MFA, email verification, password reset, scoped API keys (`bb_...`), CORS, and sharded rate limiting.
- **Billing with Stripe:** Flat, tiered, per-seat and metered subscriptions, paid by users or by organizations for their members, and access rules that know the plan.
- **Schema you can change:** Versioned migrations written for you by the Admin UI, saved queries as view collections, back-relations, aggregates and full-text search.
- **Production batteries:** Transactional `/api/v1/batch`, multipart uploads with cached thumbnails (`?thumb=200x200`) and short-lived signed file tokens, HMAC-signed outbound webhooks, SMTP/HTTP mailer, scheduled `.zip` backups & restore, Prometheus metrics, graceful `SIGINT`/`SIGTERM` drain, and Let's Encrypt Auto-TLS.
