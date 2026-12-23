<div align="center">

# 🛍️ album-commerce

自部署单店商品相册与图册商业平台 —— 参考微购相册 (wegooooo.com) 模式的完整开源单店版本。

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.0.11-blue.svg)](https://github.com/viggo-pod/album-commerce)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-339933.svg)](package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/viggo-pod/album-commerce/pulls)

**[简体中文](README-zh.md) · [English](README.md)**

</div>

**album-commerce 是一个可完全自部署的响应式单店商品相册与图册商业平台，参考 [微购相册](https://www.wegooooo.com/)（wegooooo.com）的业务形态** —— 融合公开图册/相册浏览、以图搜款、私密分享、客户定价、询单线索/订单与可选 Stripe 收款能力，并配备安全加固的管理后台、S3/Cloudflare R2 对象存储、异步任务队列与自动化存储生命周期管理。

> 如果只需要无电商、无订单、无定价的极简纯云相册，请查看轻量姊妹项目 [album-cloud](https://github.com/viggo-pod/album-cloud)。

---

## 界面预览

| 商品图册首页（移动端） | 商品详情与多规格（移动端） | 订单结算与支付（移动端 · 深色） |
| :---: | :---: | :---: |
| ![商品图册首页移动端](docs/screenshots/zh/public-catalog-mobile.png) | ![商品详情与多规格移动端](docs/screenshots/zh/public-product-mobile.png) | ![订单结算与支付移动端深色](docs/screenshots/zh/public-order-mobile.png) |

| 商品管理（移动端） | 订单管理（移动端 · 深色） | 客户定价规则（移动端） | 询单线索（移动端 · 深色） |
| :---: | :---: | :---: | :---: |
| ![商品管理移动端](docs/screenshots/zh/admin-products-mobile.png) | ![订单管理移动端深色](docs/screenshots/zh/admin-orders-mobile.png) | ![客户定价规则移动端](docs/screenshots/zh/admin-pricing-mobile.png) | ![询单线索移动端深色](docs/screenshots/zh/admin-leads-mobile.png) |

**商品图册首页（桌面端 · 深色）**

![商品图册首页桌面端深色](docs/screenshots/zh/public-catalog-desktop.png)

---

## 核心特性

- **公开门店与相册体验**：商品图册与以图搜款（`/`）、店铺动态（`/feed`）、相册详情浏览（`/albums/:slug`）、私密分享访问（`/shares/:id`）、商品详情（`/products/:slug`）、订单支付与状态页（`/orders/:id`）、本地收藏（`/favorites`）、短链跳转（`/to?code=`）、海报分享、上新 Web Push 订阅及中英文切换。
- **安全加固的管理后台**：通过自定义 6 位 Base62 入口路径访问（`/<ADMIN_ENTRY_CODE>/login`），包含数据概览、动态发布、媒体库与回收站、商品/相册编辑、客户定价规则、评论审核、询单线索、订单管理、数据分析与站点/法务设置。
- **异步任务与存储生命周期**：由独立 `task-worker` 与 `lifecycle` 进程处理视频转码、过期清理、存储垃圾回收、多语言翻译、飞书告警通知、SMTP 邮件回执、Google Drive 订单归档与 Web Push 推送任务。
- **存储与边缘代理灵活性**：支持本地磁盘存储及 S3 兼容对象存储 / Cloudflare R2（可选配 `deploy/cloudflare-r2-worker/` 代理）。
- **PWA 支持**：内置 `manifest.webmanifest`（管理端 manifest 挂在 `/<ADMIN_ENTRY_CODE>/manifest.webmanifest` 下避免泄露入口码，旧路径 `/__admin_assets__/manifest.webmanifest` 返回 `404`）与 Service Worker（仅缓存静态资源与 SPA shell，不缓存 API 响应、会话与媒体内容）。
- **PostgreSQL 17 迁移体系**：位于 `apps/api/src/db/migrations/`（`0000_v1_baseline.sql` 至 `0017_phase2_schema_convergence.sql`）。

---

## 架构与请求流程

```mermaid
flowchart TD
    V[访客 / 管理员浏览器] --> N["Nginx 边缘层 (SPA / 限流 / /api 代理)"]
    N -->|静态资源与 Shell| W["双入口 Web SPA (public & admin)"]
    N -->|/api, /health, /media, /to| A[Fastify API 服务]
    A --> P[(PostgreSQL 17)]
    A --> S["本地 / S3 / Cloudflare R2 存储"]
    A -->|入队异步任务| Q[任务与生命周期队列]
    Q --> TW["task-worker (转码 / 推送 / 翻译 / 回执 / 备份)"]
    Q --> LW["lifecycle-worker (过期 / GC / 清理)"]
    TW --> S
    LW --> S
```

### 1. 公开与管理双入口 Web
- **公开端 SPA**（`apps/web/public/App.tsx`）：
  - 规范路由：`/`、`/feed`、`/favorites`、`/albums/:slug`、`/shares/:id`、`/products/:slug`、`/orders/:id`、`/to?code=`、`/unavailable`、`/privacy-policy`、`/terms-of-service`、`/settings`
  - 兼容重定向：`/albums` → `/favorites`、`/catalog` → `/`、`/privacy` → `/privacy-policy`、`/terms` → `/terms-of-service`
- **管理端 SPA**（`apps/web/admin/App.tsx`）：
  - `/<ADMIN_ENTRY_CODE>/login`、`/<ADMIN_ENTRY_CODE>`、`feed`、`media`、`recycle-bin`、`products`、`products/new`、`products/:id`、`pricing`、`albums`、`albums/:id`、`comments`、`leads`、`orders`、`analytics`、`settings`

### 2. API 服务与契约
- 基于 Fastify 与 PostgreSQL 17 构建；共享 Schema、DTO 与路由常量位于 `packages/contracts/`。
- API 仅在 PostgreSQL 就绪后通过 `/health/ready` 探针。

### 3. CLI 入口说明
以下命令在 `apps/api` 编译后运行（也可在仓库根目录通过 `pnpm --filter @album-commerce/api <script>` 调用）：
- `node dist/db/migrate.js`（`db:migrate`）：执行数据库迁移（依赖 `DATABASE_URL`）。
- `node dist/cli/init-store.js`（`store:init`）：初始化默认单店记录（依赖 `DATABASE_URL`、`STORE_NAME`）。
- `node dist/cli/task-worker.js`（`task:worker`）：启动异步任务 Worker。
- `node dist/cli/lifecycle-worker.js --dry-run | --execute`（`lifecycle:worker`）：执行存储与生命周期扫描/清理。

### 4. 反向代理安全提示
`deploy/nginx.conf` 默认在受信内网/Cloudflare CIDR 下信任 `CF-Connecting-IP` 还原真实 IP。若源站前置的是**非 Cloudflare** 反代（如 Caddy/Traefik/宿主机 Nginx），请务必在边缘剥离或重写 `CF-Connecting-IP`，或移除 `deploy/nginx.conf` 中的私网 `set_real_ip_from`，防止请求伪造头绕过限流。

---

## 环境要求与配置

### 环境要求
- Node.js `>= 22.12`
- pnpm `11`
- PostgreSQL `17`
- Docker & Docker Compose（容器化部署与 E2E）
- `ffmpeg`（本地运行视频转码时可选；Docker 镜像已内置）

### 零密钥声明
本仓库**不包含任何真实域名、账号、密码、密钥、Webhook 或第三方凭证**。启动或部署前，请复制模板并自行填写：

```bash
# 本地开发
cp .env.example .env

# 生产部署
cp deploy/.env.example deploy/.env
```

### 必填字段（`packages/config` 启动强校验）

| 变量名 | 说明 | 要求 / `deploy/deploy.sh` 行为 |
| :--- | :--- | :--- |
| `APP_ORIGIN` | 前端完整访问源站 | 公网部署必填（禁止 `localhost`/`example.*`） |
| `PUBLIC_BASE_URL` | 生成分享链接/短链的公网基地址 | 公网部署必填 |
| `POSTGRES_DB` | PostgreSQL 数据库名 | 默认 `album_commerce` |
| `POSTGRES_USER` | PostgreSQL 用户名 | 默认 `album`（本地示例 `app`） |
| `POSTGRES_PASSWORD` | PostgreSQL 密码 | 强随机密码（`deploy/deploy.sh` 留空时自动生成） |
| `DATABASE_URL` | PostgreSQL 连接串 | 本地必填；Compose 自动拼装 |
| `SESSION_SECRET` | 会话签名密钥 | >= 32 位随机字符串（`deploy/deploy.sh` 留空时自动生成） |
| `ADMIN_ENTRY_CODE` | 后台登录入口前缀（6 位 Base62） | 公网推荐随机生成（`deploy/deploy.sh` 留空时自动生成；手动构建 `Dockerfile.web` 必须显式传 `--build-arg VITE_ADMIN_ENTRY_CODE=...`） |
| `ADMIN_EMAIL` | 管理员登录邮箱 | 公网部署必填真实邮箱（禁止 `.local`/`example.*`） |
| `ADMIN_PASSWORD` | 管理员登录密码 | 强密码（`deploy/deploy.sh` 留空时自动生成；修改后重建 `api` 生效） |
| `STORE_NAME` | 店铺名称 | 必填（如 `"My Store"`） |
| `MEDIA_ROOT` | 本地媒体存储根目录 | 本地必填（如 `./data/media`）；Compose 固定 `/data/media` |
| `COOKIE_SECURE` | Cookie 是否仅限 HTTPS | 本地/HTTP 填 `false`，生产 HTTPS 填 `true`（`deploy/deploy.sh` 可自动推导） |
| `MAX_UPLOAD_BYTES` | 单文件上传上限（字节） | 默认 `134217728`（128 MB） |
| `LOG_LEVEL` | 日志级别 | 必填（`fatal`/`error`/`warn`/`info`/`debug`/`trace`） |

### 可选扩展字段（留空即禁用对应能力）

| 模块 | 变量名 | 说明与约束 |
| :--- | :--- | :--- |
| 跨域源白名单 | `ALLOWED_ORIGINS` | 英文逗号分隔额外允许的 Origin；留空时仅信任 `APP_ORIGIN` |
| S3 / Cloudflare R2 存储 | `STORAGE_DRIVER=s3`、`S3_ENDPOINT`、`S3_REGION`、`S3_BUCKET`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY`、`S3_FORCE_PATH_STYLE` | 默认 `local`。公网部署下 `S3_ENDPOINT` 必须为公网 HTTPS |
| R2 公网 Worker 代理 | `R2_PUBLIC_WORKER_ORIGIN`、`R2_PRESIGNED_URL_TTL_SECONDS` | 见 `deploy/cloudflare-r2-worker/README.md` |
| Cloudflare 缓存清理 | `CLOUDFLARE_ZONE_ID`、`CLOUDFLARE_PURGE_TOKEN` | **须成对填写** |
| Stripe 在线收款 | `STRIPE_SECRET_KEY`、`STRIPE_WEBHOOK_SECRET` | **须成对填写** |
| Web Push 订阅提醒 | `VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_KEY`、`VAPID_SUBJECT`、`PUSH_SUBSCRIPTION_ENCRYPTION_KEY` | **须 4 项同时填写**；`deploy/deploy.sh` 留空时自动成套生成 |
| 多语言自动翻译 | `TRANSLATION_PROVIDER`、`GOOGLE_TRANSLATE_API_KEY`、`TRANSLATION_MONTHLY_CHAR_LIMIT`、`TRANSLATION_API_URL`、`TRANSLATION_API_KEY`、`TRANSLATION_API_REGION` | 支持 `google` 或 `azure` |
| 飞书告警/通知 Webhook | `FEISHU_WEBHOOK_URL`、`FEISHU_WEBHOOK_SECRET` | 仅允许飞书 / Lark 官方 HTTPS Webhook 域 |
| 邮件回执（SMTP） | `EMAIL_RECEIPT_ENABLED`、`SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE`、`SMTP_USER`、`SMTP_PASS`、`SMTP_FROM` | 启用时须补全 SMTP 各项参数 |
| 订单归档与 Google Drive | `ORDER_ARCHIVE_DIR`、`GDRIVE_ORDER_ARCHIVE_ENABLED`、`GDRIVE_FOLDER_ID`、`GDRIVE_SERVICE_ACCOUNT_JSON_BASE64`、`GDRIVE_SERVICE_ACCOUNT_KEY_FILE`、`GDRIVE_OAUTH_CLIENT_ID`、`GDRIVE_OAUTH_CLIENT_SECRET`、`GDRIVE_OAUTH_REFRESH_TOKEN` | 服务账号（固定 `https://oauth2.googleapis.com/token`）与 OAuth 二选一 |
| 运维与调优 | `HTTP_PORT`（默认 `18080`）、`LIFECYCLE_INTERVAL_SECONDS`（默认 `3600`）、`TASK_LEASE_MS`（默认 `30000`）、`BACKUP_DIR`、`INFRA_PROVIDER_NAME`、`STORAGE_PROVIDER_NAME` | 备份流程详见 `deploy/backup/restore.md` |

---

## 快速启动与部署

### 本地开发

```bash
cp .env.example .env
# 按上表补全 .env 中的必填字段

pnpm install
pnpm dev
```

### Docker Compose 部署（推荐：部署脚本）

```bash
cp deploy/.env.example deploy/.env
# 编辑 deploy/.env，填入 APP_ORIGIN、PUBLIC_BASE_URL、STORE_NAME、ADMIN_EMAIL 等必填字段

# 公网部署（强制校验非本地域名、真实邮箱与 HTTPS 存储端点）
bash deploy/deploy.sh --env-file deploy/.env

# 仅本机回环冒烟验证
bash deploy/deploy.sh --env-file deploy/.env --allow-local
```

### Docker Compose 部署（手动）

```bash
docker compose -p album-commerce-prod --env-file deploy/.env -f deploy/compose.yaml run --rm api node dist/db/migrate.js
docker compose -p album-commerce-prod --env-file deploy/.env -f deploy/compose.yaml run --rm api node dist/cli/init-store.js
docker compose -p album-commerce-prod --env-file deploy/.env -f deploy/compose.yaml up -d --build
```

---

## 目录结构

```text
album-commerce/
├── apps/
│   ├── api/                         # Fastify API、数据库迁移与 CLI Worker
│   │   ├── drizzle.config.ts
│   │   └── src/
│   └── web/                         # 双入口 Vite SPA（公开门店与管理后台）
│       ├── admin/
│       ├── public/
│       ├── src/
│       ├── static/
│       └── vite.config.ts
├── packages/
│   ├── config/                      # 运行时环境变量强校验与默认配置
│   └── contracts/                   # 共享 Schema、DTO 与路由常量
├── deploy/
│   ├── backup/                      # 在线热备脚本与恢复手册
│   ├── cloudflare-r2-worker/        # 可选 Cloudflare R2 公网代理 Worker
│   ├── compose.yaml                 # 生产 Compose 编排
│   ├── compose.e2e.yaml             # E2E 测试 Compose 编排
│   ├── deploy.sh                    # 安全加固的一键部署脚本
│   ├── Dockerfile.api               # 生产 API 镜像（含 .dev）
│   ├── Dockerfile.web               # 生产 Nginx 前端镜像（含 .dev）
│   ├── nginx.conf                   # 边缘路由、安全响应头与限流配置
│   └── .env.example                 # 生产环境变量模板
├── docs/                            # 生命周期、存储、IAM、任务、隐私与范围文档
├── e2e/                             # Playwright 端到端测试套件
├── scripts/                         # 构建、打包、校验和与 E2E 辅助脚本
├── .env.example                     # 本地开发环境变量模板
├── LICENSE
├── README.md
├── README-zh.md
└── SHA256SUMS.txt
```

---

## 验证、E2E 与备份

### 常用校验命令

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm checksums:verify
```

### 端到端测试（E2E）

```bash
pnpm e2e:install
pnpm e2e:up        # 默认以 HTTP_PORT=18085 启动 db/api/web
pnpm e2e:smoke     # 运行烟雾、PWA 与安全边界套件（chromium-mobile + webkit-mobile）
pnpm e2e:v1        # 运行 e2e/v1-current-full-journey.spec.ts
pnpm e2e:down
```

若默认端口冲突可按需覆盖：

```bash
HTTP_PORT=18086 pnpm e2e:up
E2E_BASE_URL=http://127.0.0.1:18086 pnpm e2e:v1
HTTP_PORT=18086 pnpm e2e:down
```

### 备份与恢复

详见 `deploy/backup/restore.md`。在线热备示例：

```bash
./deploy/backup/backup.sh ./backups/$(date -u +%Y%m%dT%H%M%SZ)
```

---

## 延伸文档

- 生命周期契约：[`docs/lifecycle.md`](docs/lifecycle.md)
- S3 存储契约与最小 IAM 策略：[`docs/s3-storage-contract.md`](docs/s3-storage-contract.md)、[`docs/s3-iam-policy.md`](docs/s3-iam-policy.md)
- 异步任务契约：[`docs/task-handler-contracts.md`](docs/task-handler-contracts.md)
- 隐私与数据控制：[`docs/privacy-data-controls.md`](docs/privacy-data-controls.md)
- 单店 Web 范围说明：[`docs/single-store-web-scope.md`](docs/single-store-web-scope.md)
- Cloudflare R2 Worker 代理：[`deploy/cloudflare-r2-worker/README.md`](deploy/cloudflare-r2-worker/README.md)

---

## 开源协议

本项目采用 [MIT License](LICENSE) 授权。
