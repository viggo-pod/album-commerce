<div align="center">

# 🛍️ album-commerce

Self-hosted single-store product album and catalog commerce platform — a full-featured open-source alternative in the style of 微购相册 (wegooooo.com).

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.0.11-blue.svg)](https://github.com/viggo-pod/album-commerce)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-339933.svg)](package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/viggo-pod/album-commerce/pulls)

**[English](README.md) · [简体中文](README-zh.md)**

</div>

**album-commerce is a self-hosted, responsive single-store product album and catalog commerce platform inspired by [微购相册](https://www.wegooooo.com/) (wegooooo.com)** — combining public catalog/album browsing, visual product search, private share links, customer pricing, inquiries/orders, and optional Stripe checkout with a hardened admin workspace, S3/Cloudflare R2 storage, async workers, and automated lifecycle management.

> Looking for a pure minimalist cloud album without e-commerce, orders, or pricing? See the lightweight sibling project [album-cloud](https://github.com/viggo-pod/album-cloud).

---

## Screenshots

| Product Catalog (Mobile) | Product Detail & Variants (Mobile) | Order Checkout & Payment (Mobile · Dark) |
| :---: | :---: | :---: |
| ![Product Catalog Mobile](docs/screenshots/en/public-catalog-mobile.png) | ![Product Detail Mobile](docs/screenshots/en/public-product-mobile.png) | ![Order Payment Mobile Dark](docs/screenshots/en/public-order-mobile.png) |

| Admin Products (Mobile) | Admin Orders (Mobile · Dark) | Customer Pricing Rules (Mobile) | Inquiry Leads (Mobile · Dark) |
| :---: | :---: | :---: | :---: |
| ![Admin Products Mobile](docs/screenshots/en/admin-products-mobile.png) | ![Admin Orders Mobile Dark](docs/screenshots/en/admin-orders-mobile.png) | ![Customer Pricing Rules Mobile](docs/screenshots/en/admin-pricing-mobile.png) | ![Inquiry Leads Mobile Dark](docs/screenshots/en/admin-leads-mobile.png) |

**Product Catalog (Desktop · Dark)**

![Product Catalog Desktop Dark](docs/screenshots/en/public-catalog-desktop.png)

---

## Highlights

- **Public Storefront & Album Experience**: Product catalog & visual search (`/`), store feed (`/feed`), album detail viewer (`/albums/:slug`), password/code-gated private share links (`/shares/:id`), product detail (`/products/:slug`), order checkout & payment status (`/orders/:id`), local favorites (`/favorites`), short-link redirects (`/to?code=`), shareable posters, new-arrival Web Push subscriptions, and English/Chinese switching.
- **Hardened Admin Workspace**: Accessed via a custom 6-character Base62 prefix (`/<ADMIN_ENTRY_CODE>/login`), featuring dashboard analytics, feed posts, media library & recycle bin, product & album editors, customer pricing rules, comments, inquiry leads, order management, and store/legal settings.
- **Async Workers & Storage Lifecycle**: Dedicated `task-worker` and `lifecycle` processes handle video transcoding, expiration sweeps, storage garbage collection, multilingual translation, Feishu webhook alerts, SMTP email receipts, Google Drive order archive snapshots, and Web Push campaigns.
- **Storage & Edge Flexibility**: Supports local filesystem storage as well as S3-compatible backends and Cloudflare R2 with an optional Worker proxy (`deploy/cloudflare-r2-worker/`).
- **PWA Support**: Ships `manifest.webmanifest` (admin manifest served at `/<ADMIN_ENTRY_CODE>/manifest.webmanifest` to avoid leaking the entry code; legacy `/__admin_assets__/manifest.webmanifest` returns `404`) and a Service Worker that caches only static assets and the SPA shell—never API responses, sessions, or media files.
- **PostgreSQL 17 Migrations**: Ordered Drizzle SQL migrations under `apps/api/src/db/migrations/` (`0000_v1_baseline.sql` through `0017_phase2_schema_convergence.sql`).

---

## Architecture & Request Flow

```mermaid
flowchart TD
    V[Visitor / Admin Browser] --> N["Nginx Edge (SPA, rate limits, /api proxy)"]
    N -->|Static / Shell| W["Dual-Entry Web SPA (public & admin)"]
    N -->|/api, /health, /media, /to| A[Fastify API Server]
    A --> P[(PostgreSQL 17)]
    A --> S["Local / S3 / Cloudflare R2 Storage"]
    A -->|Enqueue jobs| Q[Task & Lifecycle Queue]
    Q --> TW["task-worker (transcode, push, translate, receipts, backup)"]
    Q --> LW["lifecycle-worker (expiry, GC, cleanup)"]
    TW --> S
    LW --> S
```

### 1. Public & Admin Dual-Entry Web
- **Public SPA** (`apps/web/public/App.tsx`):
  - Canonical routes: `/`, `/feed`, `/favorites`, `/albums/:slug`, `/shares/:id`, `/products/:slug`, `/orders/:id`, `/to?code=`, `/unavailable`, `/privacy-policy`, `/terms-of-service`, `/settings`
  - Redirect aliases: `/albums` → `/favorites`, `/catalog` → `/`, `/privacy` → `/privacy-policy`, `/terms` → `/terms-of-service`
- **Admin SPA** (`apps/web/admin/App.tsx`):
  - `/<ADMIN_ENTRY_CODE>/login`, `/<ADMIN_ENTRY_CODE>`, `feed`, `media`, `recycle-bin`, `products`, `products/new`, `products/:id`, `pricing`, `albums`, `albums/:id`, `comments`, `leads`, `orders`, `analytics`, `settings`

### 2. API Server & Contracts
- Built with Fastify and backed by PostgreSQL 17; shared schemas, DTOs, and routes live in `packages/contracts/`.
- API exposes `/health/ready` only after PostgreSQL is reachable.

### 3. CLI Entry Points
Run after building `apps/api` (or via `pnpm --filter @album-commerce/api <script>` from the repo root):
- `node dist/db/migrate.js` (`db:migrate`): Applies database migrations (requires `DATABASE_URL`).
- `node dist/cli/init-store.js` (`store:init`): Initializes the default single-store record (requires `DATABASE_URL` and `STORE_NAME`).
- `node dist/cli/task-worker.js` (`task:worker`): Starts the async task worker.
- `node dist/cli/lifecycle-worker.js --dry-run | --execute` (`lifecycle:worker`): Runs storage and lifecycle scans/cleanup.

### 4. Reverse Proxy Security Baseline
`deploy/nginx.conf` trusts `CF-Connecting-IP` from internal/Cloudflare CIDRs to restore client IPs. If deployed behind a **non-Cloudflare** reverse proxy (e.g. Caddy, Traefik, or host Nginx), strip or overwrite `CF-Connecting-IP` at the edge—or remove the private `set_real_ip_from` ranges in `deploy/nginx.conf`—so clients cannot spoof headers to bypass rate limits.

---

## Configuration & Prerequisites

### Prerequisites
- Node.js `>= 22.12`
- pnpm `11`
- PostgreSQL `17`
- Docker & Docker Compose (containerized deployment and E2E)
- `ffmpeg` (optional for local video transcoding; pre-installed in Docker images)

### Zero-Secrets Policy
This repository ships **no real domains, accounts, passwords, keys, webhooks, or third-party credentials**. Copy the templates and populate your own values before starting:

```bash
# Local development
cp .env.example .env

# Production deployment
cp deploy/.env.example deploy/.env
```

### Required Environment Variables (`packages/config`)

| Variable | Description | Requirements / `deploy/deploy.sh` Behavior |
| :--- | :--- | :--- |
| `APP_ORIGIN` | Full frontend origin | Required for public deployment (forbids `localhost`/`example.*`) |
| `PUBLIC_BASE_URL` | Public base URL for share/short links | Required for public deployment |
| `POSTGRES_DB` | PostgreSQL database name | Default `album_commerce` |
| `POSTGRES_USER` | PostgreSQL user | Default `album` (local example `app`) |
| `POSTGRES_PASSWORD` | PostgreSQL password | Strong random value (auto-generated by `deploy/deploy.sh` if empty) |
| `DATABASE_URL` | PostgreSQL connection string | Required locally; assembled automatically by Compose |
| `SESSION_SECRET` | Session signing secret | Random string, >= 32 chars (auto-generated by `deploy/deploy.sh` if empty) |
| `ADMIN_ENTRY_CODE` | Admin route prefix (6-char Base62) | Random value recommended (auto-generated by `deploy/deploy.sh` if empty; manual `Dockerfile.web` builds must pass `--build-arg VITE_ADMIN_ENTRY_CODE=...`) |
| `ADMIN_EMAIL` | Admin login email | Real email required publicly (forbids `.local`/`example.*`) |
| `ADMIN_PASSWORD` | Admin login password | Strong password (auto-generated by `deploy/deploy.sh` if empty; recreate `api` after changing) |
| `STORE_NAME` | Store display name | Required (e.g. `"My Store"`) |
| `MEDIA_ROOT` | Local media storage directory | Required locally (e.g. `./data/media`); fixed to `/data/media` in Compose |
| `COOKIE_SECURE` | Restrict cookies to HTTPS | `false` for local/HTTP, `true` for HTTPS production (auto-derived by `deploy/deploy.sh`) |
| `MAX_UPLOAD_BYTES` | Per-file upload cap (bytes) | Default `134217728` (128 MB) |
| `LOG_LEVEL` | Log level | Required (`fatal`/`error`/`warn`/`info`/`debug`/`trace`) |

### Optional Integrations (Disabled When Empty)

| Module | Variables | Notes & Constraints |
| :--- | :--- | :--- |
| CORS Allowlist | `ALLOWED_ORIGINS` | Comma-separated extra origins; defaults to trusting only `APP_ORIGIN` |
| S3 / Cloudflare R2 | `STORAGE_DRIVER=s3`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | Defaults to `local`. `S3_ENDPOINT` must use public HTTPS in production |
| R2 Public Worker | `R2_PUBLIC_WORKER_ORIGIN`, `R2_PRESIGNED_URL_TTL_SECONDS` | See `deploy/cloudflare-r2-worker/README.md` |
| Cloudflare Cache Purge | `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_PURGE_TOKEN` | **Must be configured as a pair** |
| Stripe Checkout | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | **Must be configured as a pair** |
| Web Push Alerts | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_SUBSCRIPTION_ENCRYPTION_KEY` | **All 4 must be configured together**; auto-generated as a set by `deploy/deploy.sh` if empty |
| Auto Translation | `TRANSLATION_PROVIDER`, `GOOGLE_TRANSLATE_API_KEY`, `TRANSLATION_MONTHLY_CHAR_LIMIT`, `TRANSLATION_API_URL`, `TRANSLATION_API_KEY`, `TRANSLATION_API_REGION` | Supports `google` or `azure` |
| Feishu Webhook | `FEISHU_WEBHOOK_URL`, `FEISHU_WEBHOOK_SECRET` | Only official Feishu/Lark HTTPS webhook domains are permitted |
| Email Receipts | `EMAIL_RECEIPT_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | All SMTP settings required when enabled |
| Order Archive & Google Drive | `ORDER_ARCHIVE_DIR`, `GDRIVE_ORDER_ARCHIVE_ENABLED`, `GDRIVE_FOLDER_ID`, `GDRIVE_SERVICE_ACCOUNT_JSON_BASE64`, `GDRIVE_SERVICE_ACCOUNT_KEY_FILE`, `GDRIVE_OAUTH_CLIENT_ID`, `GDRIVE_OAUTH_CLIENT_SECRET`, `GDRIVE_OAUTH_REFRESH_TOKEN` | Service Account (pinned to `https://oauth2.googleapis.com/token`) or OAuth |
| Operations & Tuning | `HTTP_PORT` (`18080`), `LIFECYCLE_INTERVAL_SECONDS` (`3600`), `TASK_LEASE_MS` (`30000`), `BACKUP_DIR`, `INFRA_PROVIDER_NAME`, `STORAGE_PROVIDER_NAME` | Backup workflow documented in `deploy/backup/restore.md` |

---

## Quick Start & Deployment

### Local Development

```bash
cp .env.example .env
# Populate required variables from the table above

pnpm install
pnpm dev
```

### Docker Compose (Recommended: Deploy Script)

```bash
cp deploy/.env.example deploy/.env
# Fill in APP_ORIGIN, PUBLIC_BASE_URL, STORE_NAME, ADMIN_EMAIL, etc.

# Public deployment (enforces non-local domains, real email, and HTTPS storage endpoints)
bash deploy/deploy.sh --env-file deploy/.env

# Local loopback smoke test
bash deploy/deploy.sh --env-file deploy/.env --allow-local
```

### Docker Compose (Manual)

```bash
docker compose -p album-commerce-prod --env-file deploy/.env -f deploy/compose.yaml run --rm api node dist/db/migrate.js
docker compose -p album-commerce-prod --env-file deploy/.env -f deploy/compose.yaml run --rm api node dist/cli/init-store.js
docker compose -p album-commerce-prod --env-file deploy/.env -f deploy/compose.yaml up -d --build
```

---

## Directory Structure

```text
album-commerce/
├── apps/
│   ├── api/                         # Fastify API, DB migrations & CLI workers
│   │   ├── drizzle.config.ts
│   │   └── src/
│   └── web/                         # Dual-entry Vite SPA (public storefront & admin workspace)
│       ├── admin/
│       ├── public/
│       ├── src/
│       ├── static/
│       └── vite.config.ts
├── packages/
│   ├── config/                      # Runtime environment validation & defaults
│   └── contracts/                   # Shared schemas, DTOs & routes
├── deploy/
│   ├── backup/                      # Online backup script & restore runbook
│   ├── cloudflare-r2-worker/        # Optional R2 public proxy Worker
│   ├── compose.yaml                 # Production Compose stack
│   ├── compose.e2e.yaml             # E2E Compose stack
│   ├── deploy.sh                    # Hardened deployment script
│   ├── Dockerfile.api               # Production API image (+ .dev)
│   ├── Dockerfile.web               # Production Nginx web image (+ .dev)
│   ├── nginx.conf                   # Edge routing, headers & rate-limit config
│   └── .env.example                 # Production environment template
├── docs/                            # Lifecycle, storage, IAM, tasks, privacy & scope docs
├── e2e/                             # Playwright end-to-end test suites
├── scripts/                         # Build, release, checksum & E2E helper scripts
├── .env.example                     # Local development environment template
├── LICENSE
├── README.md
├── README-zh.md
└── SHA256SUMS.txt
```

---

## Verification, E2E & Backup

### Common Checks

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm checksums:verify
```

### End-to-End Tests (Playwright)

```bash
pnpm e2e:install
pnpm e2e:up        # Starts db/api/web on HTTP_PORT=18085 (default)
pnpm e2e:smoke     # Runs smoke, PWA & scope suites (chromium-mobile + webkit-mobile)
pnpm e2e:v1        # Runs e2e/v1-current-full-journey.spec.ts
pnpm e2e:down
```

Override the default port when needed:

```bash
HTTP_PORT=18086 pnpm e2e:up
E2E_BASE_URL=http://127.0.0.1:18086 pnpm e2e:v1
HTTP_PORT=18086 pnpm e2e:down
```

### Backup & Restore

See `deploy/backup/restore.md` for full recovery procedures. Example online backup:

```bash
./deploy/backup/backup.sh ./backups/$(date -u +%Y%m%dT%H%M%SZ)
```

---

## Documentation

- Lifecycle contracts: [`docs/lifecycle.md`](docs/lifecycle.md)
- S3 storage contract & minimal IAM policy: [`docs/s3-storage-contract.md`](docs/s3-storage-contract.md), [`docs/s3-iam-policy.md`](docs/s3-iam-policy.md)
- Async task handler contracts: [`docs/task-handler-contracts.md`](docs/task-handler-contracts.md)
- Privacy & data controls: [`docs/privacy-data-controls.md`](docs/privacy-data-controls.md)
- Single-store web scope: [`docs/single-store-web-scope.md`](docs/single-store-web-scope.md)
- Cloudflare R2 Worker proxy: [`deploy/cloudflare-r2-worker/README.md`](deploy/cloudflare-r2-worker/README.md)

---

## License

This project is licensed under the [MIT License](LICENSE).
