<div align="center">

# 🛍️ album-commerce

A self-hosted single-store product album and catalog app, built in the style of 微购相册 (wegooooo.com).

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.0.11-blue.svg)](https://github.com/viggo-pod/album-commerce)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-339933.svg)](package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/viggo-pod/album-commerce/pulls)

**[English](README.md) · [简体中文](README-zh.md)**

</div>

**album-commerce** is a **mobile-first**, open-source single-store app you can run on your own server to share product photos, price quotes, and orders in one place, similar to [微购相册](https://www.wegooooo.com/) (wegooooo.com). It is designed primarily for phones; desktop browsers work, but desktop is not the main focus. Buyers can browse catalogs, search by image, open password-protected share links, and place orders or send inquiries. You get an admin panel, optional Stripe payments, S3/Cloudflare R2 storage, and background jobs for video transcoding and cleanup.

> **Mobile-first note:** Both the storefront and the admin panel are built for mobile browsers first. Desktop layout is supported as a convenience, not a primary target. A standalone desktop client is on the roadmap below.
>
> Just want a plain photo album with no orders, pricing, or checkout? Use the lighter repo instead: [album-cloud](https://github.com/viggo-pod/album-cloud).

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

## What It Does

- **Storefront**: Product catalog with image search (`/`), store feed (`/feed`), album view (`/albums/:slug`), password/code-protected private share links (`/shares/:id`), product pages (`/products/:slug`), order & payment status (`/orders/:id`), local favorites (`/favorites`), short links (`/to?code=`), shareable posters, Web Push new-arrival alerts, and English/Chinese UI switching.
- **Admin panel**: Accessed via a custom 6-character Base62 URL prefix (`/<ADMIN_ENTRY_CODE>/login`). Includes dashboard stats, feed posts, media library and recycle bin, product and album editors, customer pricing rules, comments, inquiry leads, orders, traffic analytics, and store/policy settings.
- **Background workers**: Separate `task-worker` and `lifecycle` processes handle video transcoding, expiry cleanup, unused file cleanup, translation, Feishu alerts, SMTP order emails, Google Drive order archives, and Web Push sends.
- **Storage options**: Use local disk out of the box, or switch to S3 / Cloudflare R2 (with an optional Worker proxy in `deploy/cloudflare-r2-worker/`).
- **PWA**: Includes `manifest.webmanifest` (the admin manifest is served under `/<ADMIN_ENTRY_CODE>/manifest.webmanifest` so the entry code stays hidden; `/__admin_assets__/manifest.webmanifest` returns `404`) and a Service Worker that only caches static files and the app shell, never API calls, sessions, or media.
- **Database migrations**: Ordered PostgreSQL 17 Drizzle SQL migrations in `apps/api/src/db/migrations/` (`0000_v1_baseline.sql` through `0017_phase2_schema_convergence.sql`).

---

## How It Fits Together

```mermaid
flowchart TD
    V[Visitor / Admin Browser] --> N["Nginx (SPA, rate limits, /api proxy)"]
    N -->|Static / Shell| W["Public & Admin SPAs"]
    N -->|/api, /health, /media, /to| A[Fastify API Server]
    A --> P[(PostgreSQL 17)]
    A --> S["Local / S3 / Cloudflare R2 Storage"]
    A -->|Enqueue jobs| Q[Task & Lifecycle Queue]
    Q --> TW["task-worker (transcode, push, translate, receipts, backup)"]
    Q --> LW["lifecycle-worker (expiry, GC, cleanup)"]
    TW --> S
    LW --> S
```

### 1. Public & Admin Web Apps
- **Public app** (`apps/web/public/App.tsx`):
  - Routes: `/`, `/feed`, `/favorites`, `/albums/:slug`, `/shares/:id`, `/products/:slug`, `/orders/:id`, `/to?code=`, `/unavailable`, `/privacy-policy`, `/terms-of-service`, `/settings`
  - Redirects: `/albums` → `/favorites`, `/catalog` → `/`, `/privacy` → `/privacy-policy`, `/terms` → `/terms-of-service`
- **Admin app** (`apps/web/admin/App.tsx`):
  - `/<ADMIN_ENTRY_CODE>/login`, `/<ADMIN_ENTRY_CODE>`, `feed`, `media`, `recycle-bin`, `products`, `products/new`, `products/:id`, `pricing`, `albums`, `albums/:id`, `comments`, `leads`, `orders`, `analytics`, `settings`

### 2. API & Shared Packages
- Fastify API backed by PostgreSQL 17; shared schemas, DTOs, and route constants live in `packages/contracts/`.
- `/health/ready` only returns ready once PostgreSQL responds.

### 3. CLI Commands
Run these after building `apps/api` (or via `pnpm --filter @album-commerce/api <script>` from the repo root):
- `node dist/db/migrate.js` (`db:migrate`): run database migrations (needs `DATABASE_URL`).
- `node dist/cli/init-store.js` (`store:init`): create the initial single-store record (needs `DATABASE_URL` and `STORE_NAME`).
- `node dist/cli/task-worker.js` (`task:worker`): start the background task worker.
- `node dist/cli/lifecycle-worker.js --dry-run | --execute` (`lifecycle:worker`): check or clean up expired content and unused files.

### 4. Note on Reverse Proxies
`deploy/nginx.conf` trusts `CF-Connecting-IP` from internal and Cloudflare CIDR ranges to get the real client IP. If you put a **non-Cloudflare** proxy in front (Caddy, Traefik, host Nginx, etc.), strip or overwrite `CF-Connecting-IP` there — or remove the private `set_real_ip_from` lines in `deploy/nginx.conf` — so visitors cannot spoof headers to dodge rate limits.

---

## Requirements & Configuration

### Requirements
- Node.js `>= 22.12`
- pnpm `11`
- PostgreSQL `17`
- Docker & Docker Compose (for container deploy and E2E tests)
- `ffmpeg` (optional for local video transcoding; already in the Docker image)

### No Real Credentials Included
There are **no real domains, accounts, passwords, keys, webhooks, or third-party credentials** in this repo. Copy the templates and fill in your own values:

```bash
# Local development
cp .env.example .env

# Production deployment
cp deploy/.env.example deploy/.env
```

### Required Environment Variables (`packages/config`)

| Variable | What it's for | Rules / `deploy/deploy.sh` behavior |
| :--- | :--- | :--- |
| `APP_ORIGIN` | Full frontend origin URL | Required for public deploy (no `localhost`/`example.*`) |
| `PUBLIC_BASE_URL` | Base URL for share and short links | Required for public deploy |
| `POSTGRES_DB` | PostgreSQL database name | Default `album_commerce` |
| `POSTGRES_USER` | PostgreSQL username | Default `album` (local example `app`) |
| `POSTGRES_PASSWORD` | PostgreSQL password | Strong random value (auto-generated by `deploy/deploy.sh` if blank) |
| `DATABASE_URL` | PostgreSQL connection string | Required locally; built automatically in Compose |
| `SESSION_SECRET` | Session signing secret | Random string, >= 32 chars (auto-generated by `deploy/deploy.sh` if blank) |
| `ADMIN_ENTRY_CODE` | Admin URL prefix (6-char Base62) | Random value recommended (auto-generated by `deploy/deploy.sh` if blank; manual `Dockerfile.web` builds must pass `--build-arg VITE_ADMIN_ENTRY_CODE=...`) |
| `ADMIN_EMAIL` | Admin login email | Real email required publicly (no `.local`/`example.*`) |
| `ADMIN_PASSWORD` | Admin login password | Strong password (auto-generated by `deploy/deploy.sh` if blank; recreate `api` after changing) |
| `STORE_NAME` | Store display name | Required (e.g. `"My Store"`) |
| `MEDIA_ROOT` | Local media folder | Required locally (e.g. `./data/media`); fixed to `/data/media` in Compose |
| `COOKIE_SECURE` | Send cookies over HTTPS only | `false` for local/HTTP, `true` for HTTPS prod (auto-set by `deploy/deploy.sh`) |
| `MAX_UPLOAD_BYTES` | Per-file upload limit (bytes) | Default `134217728` (128 MB) |
| `LOG_LEVEL` | Log level | Required (`fatal`/`error`/`warn`/`info`/`debug`/`trace`) |

### Optional Integrations (Off When Empty)

| Feature | Variables | Notes |
| :--- | :--- | :--- |
| Extra CORS origins | `ALLOWED_ORIGINS` | Comma-separated; defaults to trusting only `APP_ORIGIN` |
| S3 / Cloudflare R2 | `STORAGE_DRIVER=s3`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | Defaults to `local`. `S3_ENDPOINT` must use public HTTPS in prod |
| R2 Public Worker | `R2_PUBLIC_WORKER_ORIGIN`, `R2_PRESIGNED_URL_TTL_SECONDS` | See `deploy/cloudflare-r2-worker/README.md` |
| Cloudflare Cache Purge | `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_PURGE_TOKEN` | **Set both together** |
| Stripe Checkout | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | **Set both together** |
| Web Push Alerts | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_SUBSCRIPTION_ENCRYPTION_KEY` | **Set all 4 together**; `deploy/deploy.sh` generates a full set if blank |
| Auto Translation | `TRANSLATION_PROVIDER`, `GOOGLE_TRANSLATE_API_KEY`, `TRANSLATION_MONTHLY_CHAR_LIMIT`, `TRANSLATION_API_URL`, `TRANSLATION_API_KEY`, `TRANSLATION_API_REGION` | Supports `google` or `azure` |
| Feishu Webhook | `FEISHU_WEBHOOK_URL`, `FEISHU_WEBHOOK_SECRET` | Only official Feishu/Lark HTTPS webhook domains are allowed |
| Email Receipts | `EMAIL_RECEIPT_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Fill in all SMTP fields when turned on |
| Order Archive & Google Drive | `ORDER_ARCHIVE_DIR`, `GDRIVE_ORDER_ARCHIVE_ENABLED`, `GDRIVE_FOLDER_ID`, `GDRIVE_SERVICE_ACCOUNT_JSON_BASE64`, `GDRIVE_SERVICE_ACCOUNT_KEY_FILE`, `GDRIVE_OAUTH_CLIENT_ID`, `GDRIVE_OAUTH_CLIENT_SECRET`, `GDRIVE_OAUTH_REFRESH_TOKEN` | Service Account (fixed to `https://oauth2.googleapis.com/token`) or OAuth |
| Ports, Backups & Tuning | `HTTP_PORT` (`18080`), `LIFECYCLE_INTERVAL_SECONDS` (`3600`), `TASK_LEASE_MS` (`30000`), `BACKUP_DIR`, `INFRA_PROVIDER_NAME`, `STORAGE_PROVIDER_NAME` | See `deploy/backup/restore.md` for backups |

---

## Getting Started

### Local Dev

```bash
cp .env.example .env
# Fill in the required values listed above

pnpm install
pnpm dev
```

### Docker Compose (Using the Deploy Script)

```bash
cp deploy/.env.example deploy/.env
# Fill in APP_ORIGIN, PUBLIC_BASE_URL, STORE_NAME, ADMIN_EMAIL, etc.

# Public deploy (checks for non-local domains, real email, and HTTPS storage endpoints)
bash deploy/deploy.sh --env-file deploy/.env

# Local loopback test
bash deploy/deploy.sh --env-file deploy/.env --allow-local
```

### Docker Compose (Manual)

```bash
docker compose -p album-commerce-prod --env-file deploy/.env -f deploy/compose.yaml run --rm api node dist/db/migrate.js
docker compose -p album-commerce-prod --env-file deploy/.env -f deploy/compose.yaml run --rm api node dist/cli/init-store.js
docker compose -p album-commerce-prod --env-file deploy/.env -f deploy/compose.yaml up -d --build
```

---

## Project Layout

```text
album-commerce/
├── apps/
│   ├── api/                         # Fastify API, DB migrations & workers
│   │   ├── drizzle.config.ts
│   │   └── src/
│   └── web/                         # Vite SPAs (public storefront & admin)
│       ├── admin/
│       ├── public/
│       ├── src/
│       ├── static/
│       └── vite.config.ts
├── packages/
│   ├── config/                      # Env parsing & validation
│   └── contracts/                   # Shared schemas, DTOs & routes
├── deploy/
│   ├── backup/                      # Backup script & restore guide
│   ├── cloudflare-r2-worker/        # Optional R2 proxy Worker
│   ├── compose.yaml                 # Production Compose file
│   ├── compose.e2e.yaml             # E2E Compose file
│   ├── deploy.sh                    # Deploy script with basic safety checks
│   ├── Dockerfile.api               # Production API image (+ .dev)
│   ├── Dockerfile.web               # Production Nginx web image (+ .dev)
│   ├── nginx.conf                   # Routing, headers & rate limits
│   └── .env.example                 # Production env template
├── docs/                            # Docs (lifecycle, storage, IAM, tasks, privacy, scope)
├── e2e/                             # Playwright tests
├── scripts/                         # Build, release, checksum & E2E scripts
├── .env.example                     # Local env template
├── LICENSE
├── README.md
├── README-zh.md
└── SHA256SUMS.txt
```

---

## Checks, E2E & Backups

### Local Checks

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm checksums:verify
```

### E2E Tests (Playwright)

```bash
pnpm e2e:install
pnpm e2e:up        # Starts db/api/web on HTTP_PORT=18085 by default
pnpm e2e:smoke     # Runs smoke, PWA & scope tests (chromium-mobile + webkit-mobile)
pnpm e2e:v1        # Runs e2e/v1-current-full-journey.spec.ts
pnpm e2e:down
```

To use a different port:

```bash
HTTP_PORT=18086 pnpm e2e:up
E2E_BASE_URL=http://127.0.0.1:18086 pnpm e2e:v1
HTTP_PORT=18086 pnpm e2e:down
```

### Backup & Restore

Full steps are in `deploy/backup/restore.md`. To run an online backup:

```bash
./deploy/backup/backup.sh ./backups/$(date -u +%Y%m%dT%H%M%SZ)
```

---

## Roadmap

- **Desktop client (`desktop`)**: Planned only. The current public repo ships the mobile-first web apps and API (`apps/web`, `apps/api`); desktop support is not the main direction right now.

---

## More Docs

- Lifecycle rules: [`docs/lifecycle.md`](docs/lifecycle.md)
- S3 storage rules & IAM policy: [`docs/s3-storage-contract.md`](docs/s3-storage-contract.md), [`docs/s3-iam-policy.md`](docs/s3-iam-policy.md)
- Background task notes: [`docs/task-handler-contracts.md`](docs/task-handler-contracts.md)
- Privacy & data controls: [`docs/privacy-data-controls.md`](docs/privacy-data-controls.md)
- Single-store scope: [`docs/single-store-web-scope.md`](docs/single-store-web-scope.md)
- Cloudflare R2 Worker proxy: [`deploy/cloudflare-r2-worker/README.md`](deploy/cloudflare-r2-worker/README.md)

---

## License

Released under the [MIT License](LICENSE).
