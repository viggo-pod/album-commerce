# Backup and Restore

`deploy/backup/backup.sh` 采用 **PostgreSQL 在线热备（`pg_dump` 一致性事务快照）**，生成 `database.sql`、`database.sql.sha256` 与 `backup-manifest.json`（`snapshotMode: "pg-online-hot-backup"`，`writesQuiesced: false`），并支持通过 `BACKUP_RCLONE_REMOTE` 或 `BACKUP_SYNC_CMD` 将备份目录同步到异地存储；对象存储媒体依赖 Cloudflare R2 版本保留与异地冷备。

## Create an online hot backup

无需停止 `api`、`lifecycle` 或 `task-worker`，确保 Compose 数据库 `db` 处于运行状态即可执行：

```bash
docker compose -p "${COMPOSE_PROJECT_NAME:-album-commerce-prod}" --env-file deploy/.env -f deploy/compose.yaml up -d db
./deploy/backup/backup.sh ./backups/$(date -u +%Y%m%dT%H%M%SZ)
```

可选启用异地同步：

```bash
BACKUP_RCLONE_REMOTE=r2-backup:album-pg-backups ./deploy/backup/backup.sh
```

脚本不会把数据库密码写入文件；备份目录权限限定为 `0700`（`database.sql` 为 `0600`），只应由部署管理员读取。

## Restore a database

恢复前先停止 `api`、`web`、`lifecycle` 与 `task-worker`，避免恢复期间继续写入，校验 `sha256sum -c database.sql.sha256` 后导入：

```bash
docker compose -p "${COMPOSE_PROJECT_NAME:-album-commerce-prod}" --env-file deploy/.env -f deploy/compose.yaml stop api web lifecycle task-worker
(cd ./backups/restore-drill && sha256sum -c database.sql.sha256)
db_user="$(docker compose -p "${COMPOSE_PROJECT_NAME:-album-commerce-prod}" --env-file deploy/.env -f deploy/compose.yaml exec -T db printenv POSTGRES_USER | tr -d '\r\n')"
db_name="$(docker compose -p "${COMPOSE_PROJECT_NAME:-album-commerce-prod}" --env-file deploy/.env -f deploy/compose.yaml exec -T db printenv POSTGRES_DB | tr -d '\r\n')"
docker compose -p "${COMPOSE_PROJECT_NAME:-album-commerce-prod}" --env-file deploy/.env -f deploy/compose.yaml exec -T db psql -U "$db_user" -d "$db_name" < ./backups/restore-drill/database.sql
```

恢复后启动全栈服务并验证 `/health/ready` 与公开接口正常响应：

```bash
docker compose -p "${COMPOSE_PROJECT_NAME:-album-commerce-prod}" --env-file deploy/.env -f deploy/compose.yaml up -d
curl --fail http://127.0.0.1:${HTTP_PORT:-8080}/health/ready
```
