# S3 Storage Contract

## Access Model

S3-compatible / Cloudflare R2 buckets must remain private. Browsers do not read private buckets directly; access to original files and private album media goes through Fastify API authorization (or short-lived presigned URLs). Public album variants may be served through a controlled edge Worker proxy (`deploy/cloudflare-r2-worker/`), never by making the bucket `public-read`.

## Upload Contract

`StorageAdapter.put` requires callers to supply a non-negative safe integer `contentLength`. Multipart uploads, resumable uploads, media recovery, and variant writes all compute this value explicitly. S3-compatible endpoints use AWS SDK `WHEN_REQUIRED` checksum mode so unknown-length streams do not trigger invalid `x-amz-decoded-content-length` headers while still sending `Content-Length`.

## Lifecycle & Backup Boundary

- `StorageAdapter.deletePrefix` deletes objects under a validated media UUID prefix (`media/<uuid>`); it does not expose arbitrary bucket-root or version-level deletion to application workers.
- `deploy/backup/backup.sh` performs online PostgreSQL `pg_dump` hot backups and records the active `storageDriver` in `backup-manifest.json`; it does **not** back up object storage contents. For S3 / Cloudflare R2 deployments, enable bucket versioning / retention and configure scheduled off-site replication or `rclone sync --backup-dir` separately.
- Follow [`s3-iam-policy.md`](./s3-iam-policy.md) to grant least-privilege credentials to API, worker, lifecycle, and backup roles.
