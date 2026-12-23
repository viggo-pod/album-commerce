# Cloudflare R2 单一私有桶与 Worker 边缘隔离部署指南

## 架构与安全边界

1. **单一私有 Bucket，禁止直绑公网域名**：
   - 在 Cloudflare Dashboard 开通 R2 后，仅创建 1 个私有 Bucket（如 `album-commerce-media-private`）。
   - **严禁**开启 `r2.dev` 公开地址或将自定义域名直接绑定到 R2 Bucket，避免绕过权限直接读取私密相册或原图 `original.*`。
2. **公开变体（`public/media/<uuid>/*`）强制经本 Worker 出网**：
   - `worker.mjs` 仅放行 `public/media/<uuid>/(thumbnail.webp|medium.webp|poster.webp|video.mp4)`。
   - 原图（`original.*`）及未公开/私密前缀永不进入 `public/`，且 Worker 正则直接拦截并返回 `404`。
   - Worker 原生支持 HTTP `Range` / `206 Partial Content` / `416` 与 Edge Cache，并强制输出 `X-Robots-Tag: noindex, nofollow`、搜索引擎爬虫拦截（`403`）、私域聊天预览 UA 放行与可选 Hotlink `ALLOWED_REFERER_HOSTS` 校验。
3. **私密相册与受控原图走 API 短时 Presigned URL**：
   - 访客访问私密相册变体或授权下载原图时，Fastify API 实时鉴权后 302 跳转至 60~180 秒（默认 120 秒）R2 Presigned URL（响应头 `Cache-Control: private, no-store`、`Referrer-Policy: no-referrer`）。
4. **状态切换与主动 Purge**：
   - 当相册从 `public` 转为 `private` / `draft` / `archived` / 到期或媒资删除时，API / lifecycle-worker 会先删除 `public/media/<uuid>/` 对象，并调用 Cloudflare Cache Purge API 清除边缘节点缓存。

## 上线步骤

1. 在 Cloudflare Dashboard 启用 R2，创建单一私有 Bucket，并生成具备 Object Read & Write 权限的 R2 S3 API Token（Access Key ID / Secret Access Key）与 Account S3 Endpoint（`https://<account_id>.r2.cloudflarestorage.com`）。
2. 生成具备目标域名 Zone `Cache Purge` 权限的 Cloudflare API Token，记录 `CLOUDFLARE_ZONE_ID` 与 `CLOUDFLARE_PURGE_TOKEN`。
3. 复制 `wrangler.toml.example` 为 `wrangler.toml`（勿提交含真实域名的内部配置，或单独托管于运维仓库），填入私有 Bucket 名称、Worker 自定义路由域名（如 `https://media.your-domain.com`）与 `ALLOWED_REFERER_HOSTS`，执行 `wrangler deploy`。
4. 在宿主机 `deploy/.env` 补全以下变量后执行 `bash deploy/deploy.sh`：
   - `STORAGE_DRIVER=s3`
   - `S3_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com`
   - `S3_REGION=auto`
   - `S3_BUCKET=<private-bucket-name>`
   - `S3_ACCESS_KEY_ID=<r2-access-key>`
   - `S3_SECRET_ACCESS_KEY=<r2-secret-key>`
   - `S3_FORCE_PATH_STYLE=false`
   - `R2_PUBLIC_WORKER_ORIGIN=https://media.your-domain.com`
   - `R2_PRESIGNED_URL_TTL_SECONDS=120`
   - `CLOUDFLARE_ZONE_ID=<zone-id>`
   - `CLOUDFLARE_PURGE_TOKEN=<purge-token>`
5. **R2 防误删冷备**：在 Cloudflare R2 Bucket 开启 Object Versioning / Retention 或配置定时 `rclone sync --backup-dir` 异地只追加归档；源站 `deploy/backup/backup.sh` 仅负责 PostgreSQL 在线 `pg_dump` 热备。
