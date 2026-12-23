# S3 IAM Policy

## Goal

Keep S3-compatible / Cloudflare R2 buckets private. Application services access media through API authorization or a controlled edge Worker proxy; no runtime role should modify bucket policies, grant public ACLs, or read unrelated buckets.

## Role Boundaries

Replace `<MEDIA_BUCKET>` and `<BACKUP_BUCKET>` with the actual bucket names in your environment.

### API

- `s3:GetBucketVersioning` on `arn:aws:s3:::<MEDIA_BUCKET>`
- `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` scoped to `arn:aws:s3:::<MEDIA_BUCKET>/media/*` (and `public/media/*` when using the R2 public Worker layout)
- Deny `s3:ListAllMyBuckets`, `s3:PutBucketPolicy`, `s3:PutObjectAcl`, and anonymous reads.

### Worker & Lifecycle

- Same scoped media read/write permissions as API, plus `s3:ListBucket` restricted by `s3:prefix` (`media/` / `public/media/`).
- Workers must never delete bucket roots, unrelated buckets, or unvalidated prefixes.

### Backup

- Read-only versioning access on the media bucket (`s3:ListBucketVersions`, `s3:GetObjectVersion`) and write-only archive access to a separate versioned backup bucket (`s3:PutObject`).
- `deploy/backup/backup.sh` backs up PostgreSQL only (`pg_dump`) and records `storageDriver` in `backup-manifest.json`. Object-storage retention, versioning, and off-site replication must be configured independently on the storage provider.

## Bucket Policy Baseline

- Deny anonymous `s3:GetObject`.
- Deny requests where `aws:SecureTransport=false`.
- Deny `s3:PutObjectAcl` setting `public-read`.
- Keep object versioning / retention enabled and audit restores with short-lived credentials.
