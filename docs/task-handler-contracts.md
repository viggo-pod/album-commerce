# Task Handler Contracts

## Goal

The async task queue only executes registered, trusted handlers with explicit producers, validated payloads, and idempotent boundaries. The queue `kind` plus `payload.task` forms the handler dispatch key; unregistered task keys fail closed.

## Registered Handlers

### `upload:storage-cleanup`
- Producer: failed-upload cleanup and post-delete storage cleanup paths.
- Payload: `{ "task": "storage-cleanup", "prefix": "media/<UUID>", "error"?: string }`.
- Constraints: `prefix` must target a single media UUID directory; lease is validated before and after execution; failures retry or transition to `failed`.

### `report:cdn-invalidation`
- Producer: media delete, recycle, and lifecycle cleanup outbox paths.
- Payload: `{ "task": "cdn-invalidation", "paths": string[] }`.
- Constraints: 1–32 items per payload; paths are strictly validated before calling the CDN/edge purge adapter.

### `export:organization-data`
- Producer: `POST /api/v1/admin/exports` with caller idempotency key (`kind=export`).
- Payload: `{ "task": "organization-data", "format": "json", "exportKey": "exports/<organizationUUID>/<exportUUID>.json" }`.
- Output: exports store profile, safe member metadata, device metadata, media metadata, and audit events—never session tokens, recovery tokens, password hashes, or object binaries.
- Constraints: lease validated before and after generation; object key must match the active store namespace; download requires authenticated admin access and completed status.

### Media, Notification & Archive Workers
- Asynchronous video transcoding, Web Push campaigns, poster/campaign copy translation (when `TRANSLATION_PROVIDER` is configured), Feishu webhook alerts, SMTP email receipts, and optional Google Drive order archive snapshots run under `apps/api/src/cli/task-worker.ts` and `apps/api/src/cli/lifecycle-worker.ts`.
- Any future or unsupported task key without a registered handler must fail explicitly rather than faking success.

## Verification Checklist
- Lease loss, duplicate execution, cancel, replay, max-attempt failure, and cross-namespace rejection tests.
- Real PostgreSQL 17 integration test coverage (`apps/api/src/infra/task-queue.test.ts` and `apps/api/src/infra/resumable-upload.test.ts`).
