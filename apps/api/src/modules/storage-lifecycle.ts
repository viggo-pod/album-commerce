import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import { z } from 'zod';

import {
  albumItems,
  albums,
  apiIdempotencyRecords,
  auditLogs,
  leads,
  media,
  organizations,
  products,
  productVariants,
  recycleBinItems,
  resumableUploadSessions,
  storeSettings,
  taxonomies,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  sendLocalizedError,
  tApi,
  type ApiMessageKey,
} from '../i18n/index.js';
import { LocalStorageAdapter, type StorageAdapter } from '../infra/storage.js';
import {
  revokePublicPrefixForDeletedMedia,
  type R2PublicEdgeConfig,
  type R2PublicEdgeStorageOptions,
} from '../infra/r2-public-media.js';
import type { TaskQueue } from '../infra/task-queue.js';
import { scheduleAlbumExpiration } from './album-lifecycle.js';
import { parseUuidParam } from './validation-helpers.js';
import {
  assertTrustedOrigin,
  requirePermission,
  requireTrustedAppOrigin,
  type AuthenticatedAdmin,
} from './auth.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const RESUMABLE_UPLOAD_ABANDONMENT_MS = DAY_MS;
const RESUMABLE_UPLOAD_RETENTION_MS = 30 * DAY_MS;

export function resumableUploadAbandonmentCutoff(now: Date): Date {
  return new Date(now.getTime() - RESUMABLE_UPLOAD_ABANDONMENT_MS);
}

export function resumableUploadRetentionCutoff(now: Date): Date {
  return new Date(now.getTime() - RESUMABLE_UPLOAD_RETENTION_MS);
}

async function cleanupResumableUploads(
  database: Database,
  storage: StorageAdapter,
  mediaRoot: string,
  now: Date,
  execute: boolean,
): Promise<number> {
  const abandonmentCutoff = resumableUploadAbandonmentCutoff(now);
  const abandoned = await database
    .select({ id: resumableUploadSessions.id })
    .from(resumableUploadSessions)
    .where(
      and(
        lte(resumableUploadSessions.updatedAt, abandonmentCutoff),
        or(
          eq(resumableUploadSessions.status, 'active'),
          and(
            eq(resumableUploadSessions.status, 'finalizing'),
            or(
              isNull(resumableUploadSessions.finalizationLeaseUntil),
              lte(resumableUploadSessions.finalizationLeaseUntil, now),
            ),
          ),
        ),
      ),
    );
  if (!execute) return abandoned.length;

  for (const session of abandoned) {
    const [aborted] = await database
      .update(resumableUploadSessions)
      .set({
        status: 'aborted',
        finalizationOwner: null,
        finalizationLeaseUntil: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(resumableUploadSessions.id, session.id),
          lte(resumableUploadSessions.updatedAt, abandonmentCutoff),
          or(
            eq(resumableUploadSessions.status, 'active'),
            and(
              eq(resumableUploadSessions.status, 'finalizing'),
              or(
                isNull(resumableUploadSessions.finalizationLeaseUntil),
                lte(resumableUploadSessions.finalizationLeaseUntil, now),
              ),
            ),
          ),
        ),
      )
      .returning({ id: resumableUploadSessions.id });
    if (aborted) {
      await storage.deletePrefix(`.uploads/${session.id}/chunks`);
      await rm(join(mediaRoot, '.uploads', session.id), {
        recursive: true,
        force: true,
      });
    }
  }

  const abortedSessions = await database
    .select({ id: resumableUploadSessions.id })
    .from(resumableUploadSessions)
    .where(eq(resumableUploadSessions.status, 'aborted'));
  for (const session of abortedSessions) {
    await storage.deletePrefix(`.uploads/${session.id}/chunks`);
    await rm(join(mediaRoot, '.uploads', session.id), {
      recursive: true,
      force: true,
    });
  }

  const retainedUntil = resumableUploadRetentionCutoff(now);
  const expiredTerminalSessions = await database
    .delete(resumableUploadSessions)
    .where(
      and(
        lte(resumableUploadSessions.updatedAt, retainedUntil),
        or(
          eq(resumableUploadSessions.status, 'aborted'),
          eq(resumableUploadSessions.status, 'completed'),
        ),
      ),
    )
    .returning({ id: resumableUploadSessions.id });
  for (const session of expiredTerminalSessions) {
    await storage.deletePrefix(`.uploads/${session.id}/chunks`);
    await rm(join(mediaRoot, '.uploads', session.id), {
      recursive: true,
      force: true,
    });
  }
  return abandoned.length;
}
export const DEFAULT_RECYCLE_RETENTION_DAYS = 30;
export const DEFAULT_STORAGE_WARNING_PERCENT = 80;
export const RESERVATION_TTL_MS = 15 * 60 * 1000;

const MAX_SAFE_ENTITLEMENT_QUOTA_BYTES = 10 * 1024 * 1024 * 1024 * 1024;
const MAX_SAFE_ENTITLEMENT_FILE_BYTES = 2 * 1024 * 1024 * 1024;

export const entitlementSchema = z
  .object({
    storageQuotaBytes: z
      .number()
      .int()
      .positive()
      .max(MAX_SAFE_ENTITLEMENT_QUOTA_BYTES)
      .optional(),
    singleFileMaxBytes: z
      .number()
      .int()
      .positive()
      .max(MAX_SAFE_ENTITLEMENT_FILE_BYTES)
      .optional(),
    maxVideoBytes: z
      .number()
      .int()
      .positive()
      .max(MAX_SAFE_ENTITLEMENT_FILE_BYTES)
      .optional(),
    recycleRetentionDays: z.number().int().min(30).max(3_650).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.storageQuotaBytes !== undefined &&
      value.singleFileMaxBytes !== undefined &&
      value.singleFileMaxBytes > value.storageQuotaBytes
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['singleFileMaxBytes'],
        message: 'Single file limit cannot exceed storage quota',
      });
    }
    if (
      value.storageQuotaBytes !== undefined &&
      value.maxVideoBytes !== undefined &&
      value.maxVideoBytes > value.storageQuotaBytes
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['maxVideoBytes'],
        message: 'Video limit cannot exceed storage quota',
      });
    }
  });

export class StorageLimitError extends Error {
  readonly messageKey: ApiMessageKey;

  constructor(
    public readonly code:
      | 'STORAGE_QUOTA_EXCEEDED'
      | 'SINGLE_FILE_LIMIT_EXCEEDED'
      | 'VIDEO_FILE_LIMIT_EXCEEDED',
    message: string,
    public readonly details: Record<string, number> = {},
  ) {
    super(message);
    this.name = 'StorageLimitError';
    switch (code) {
      case 'STORAGE_QUOTA_EXCEEDED':
        this.messageKey = 'api.storage.membershipStorageQuota';
        break;
      default:
        this.messageKey = 'api.storage.membershipSingleFileLimit';
        break;
    }
  }
}

type StorageExecutor = Pick<
  Database,
  'select' | 'insert' | 'update' | 'delete'
>;

export interface StorageReservationFence {
  sessionId: string;
  finalizationOwner: string;
}

export interface OrganizationEntitlementRecord {
  organizationId: string;
  storageQuotaBytes: number;
  singleFileMaxBytes: number;
  maxVideoBytes: number;
  recycleRetentionDays: number;
  updatedAt: Date;
}

export interface OrganizationStorageUsageRecord {
  organizationId: string;
  usedBytes: number;
  reservedBytes: number;
  mediaCount: number;
  updatedAt: Date;
}

export interface StorageReservationRecord {
  id: string;
  organizationId: string;
  idempotencyKey: string;
  bytes: number;
  mediaCount: number;
  status: 'pending' | 'committed' | 'released' | 'expired';
  expiresAt: Date;
  createdAt: Date;
  finalizedAt: Date | null;
}

const pendingStorageReservations = new Map<string, StorageReservationRecord>();

export async function ensureOrganizationEntitlement(
  database: StorageExecutor,
  organizationId: string,
): Promise<OrganizationEntitlementRecord> {
  const [org] = await database
    .select()
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .limit(1);
  if (!org) throw new Error('Organization was not found');
  return {
    organizationId: org.id,
    storageQuotaBytes: org.storageQuotaBytes,
    singleFileMaxBytes: org.singleFileMaxBytes,
    maxVideoBytes: org.maxVideoBytes,
    recycleRetentionDays: org.recycleRetentionDays,
    updatedAt: org.updatedAt,
  };
}

export async function ensureStorageUsage(
  database: StorageExecutor,
  organizationId: string,
): Promise<OrganizationStorageUsageRecord> {
  const [org] = await database
    .select()
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .limit(1);
  if (!org) throw new Error('Organization was not found');
  return {
    organizationId: org.id,
    usedBytes: org.usedBytes,
    reservedBytes: org.reservedBytes,
    mediaCount: org.mediaCount,
    updatedAt: org.updatedAt,
  };
}

export async function storageUsage(
  database: StorageExecutor,
  organizationId: string,
): Promise<{
  usedBytes: number;
  reservedBytes: number;
  mediaCount: number;
}> {
  const usage = await ensureStorageUsage(database, organizationId);
  return {
    usedBytes: usage.usedBytes,
    reservedBytes: usage.reservedBytes,
    mediaCount: usage.mediaCount,
  };
}

export async function storageSnapshot(
  database: StorageExecutor,
  organizationId: string,
) {
  const entitlement = await ensureOrganizationEntitlement(
    database,
    organizationId,
  );
  const usage = await storageUsage(database, organizationId);
  const warningBytes = Math.floor(
    entitlement.storageQuotaBytes * (DEFAULT_STORAGE_WARNING_PERCENT / 100),
  );
  return {
    entitlement,
    usage,
    warningBytes,
    warning: usage.usedBytes + usage.reservedBytes >= warningBytes,
    overQuota:
      usage.usedBytes + usage.reservedBytes > entitlement.storageQuotaBytes,
  };
}

export function purgeAtFrom(
  now: Date,
  retentionDays: number = DEFAULT_RECYCLE_RETENTION_DAYS,
): Date {
  return new Date(now.getTime() + Math.max(30, retentionDays) * DAY_MS);
}

export async function assertStorageCapacity(
  database: StorageExecutor,
  organizationId: string,
  bytes: number,
  kind: 'image' | 'video' = 'image',
): Promise<OrganizationEntitlementRecord> {
  const entitlement = await ensureOrganizationEntitlement(
    database,
    organizationId,
  );
  const usage = await storageUsage(database, organizationId);
  const singleFileLimit =
    kind === 'video'
      ? Math.min(entitlement.singleFileMaxBytes, entitlement.maxVideoBytes)
      : entitlement.singleFileMaxBytes;
  if (bytes > singleFileLimit) {
    throw new StorageLimitError(
      kind === 'video'
        ? 'VIDEO_FILE_LIMIT_EXCEEDED'
        : 'SINGLE_FILE_LIMIT_EXCEEDED',
      'Upload exceeds the membership single-file limit',
      { limit: singleFileLimit, requested: bytes },
    );
  }
  if (
    usage.usedBytes + usage.reservedBytes + bytes >
    entitlement.storageQuotaBytes
  ) {
    throw new StorageLimitError(
      'STORAGE_QUOTA_EXCEEDED',
      'Upload exceeds the membership storage quota',
      {
        quota: entitlement.storageQuotaBytes,
        used: usage.usedBytes,
        reserved: usage.reservedBytes,
        requested: bytes,
      },
    );
  }
  return entitlement;
}

export async function reserveStorage(
  database: Database,
  input: {
    organizationId: string;
    bytes: number;
    mediaCount: number;
    idempotencyKey?: string;
    now?: Date;
  },
  fence?: StorageReservationFence,
): Promise<StorageReservationRecord> {
  const now = input.now ?? new Date();
  const idempotencyKey = input.idempotencyKey ?? randomUUID();
  return database.transaction(async (transaction) => {
    if (fence) {
      const [lease] = await transaction
        .select({ id: resumableUploadSessions.id })
        .from(resumableUploadSessions)
        .where(
          and(
            eq(resumableUploadSessions.id, fence.sessionId),
            eq(resumableUploadSessions.status, 'finalizing'),
            eq(
              resumableUploadSessions.finalizationOwner,
              fence.finalizationOwner,
            ),
            gt(resumableUploadSessions.finalizationLeaseUntil, new Date()),
          ),
        )
        .for('update')
        .limit(1);
      if (!lease) throw new Error('Upload finalization lease was lost');
    }
    await transaction.execute(
      sql`select id from organizations where id = ${input.organizationId} for update`,
    );
    const [organization] = await transaction
      .select()
      .from(organizations)
      .where(eq(organizations.id, input.organizationId))
      .limit(1);
    if (!organization) throw new Error('Organization was not found');
    const availableBytes =
      organization.storageQuotaBytes -
      organization.usedBytes -
      organization.reservedBytes;
    if (input.bytes > availableBytes) {
      throw new StorageLimitError(
        'STORAGE_QUOTA_EXCEEDED',
        'Upload exceeds the membership storage quota',
        {
          quota: organization.storageQuotaBytes,
          used: organization.usedBytes,
          reserved: organization.reservedBytes,
          requested: input.bytes,
        },
      );
    }
    const reservation: StorageReservationRecord = {
      id: randomUUID(),
      organizationId: input.organizationId,
      idempotencyKey,
      bytes: input.bytes,
      mediaCount: input.mediaCount,
      status: 'pending',
      expiresAt: new Date(now.getTime() + RESERVATION_TTL_MS),
      createdAt: now,
      finalizedAt: null,
    };
    await transaction
      .update(organizations)
      .set({
        reservedBytes: sql`${organizations.reservedBytes} + ${input.bytes}`,
        updatedAt: now,
      })
      .where(eq(organizations.id, input.organizationId));
    pendingStorageReservations.set(reservation.id, reservation);
    return reservation;
  });
}

export async function finalizeStorageReservation(
  database: Database,
  reservationId: string,
  committedBytes: number,
  committedMediaCount: number,
  now = new Date(),
  fence?: { sessionId: string; finalizationOwner: string },
): Promise<boolean> {
  const reservation = pendingStorageReservations.get(reservationId);
  if (!reservation) return false;
  if (reservation.status === 'committed') return true;
  if (reservation.status !== 'pending') return false;
  return database.transaction(async (transaction) => {
    if (fence) {
      const [lease] = await transaction
        .select({ id: resumableUploadSessions.id })
        .from(resumableUploadSessions)
        .where(
          and(
            eq(resumableUploadSessions.id, fence.sessionId),
            eq(resumableUploadSessions.status, 'finalizing'),
            eq(
              resumableUploadSessions.finalizationOwner,
              fence.finalizationOwner,
            ),
            gt(resumableUploadSessions.finalizationLeaseUntil, now),
          ),
        )
        .for('update')
        .limit(1);
      if (!lease) return false;
    }
    await transaction.execute(
      sql`select id from organizations where id = ${reservation.organizationId} for update`,
    );
    await transaction
      .update(organizations)
      .set({
        usedBytes: sql`${organizations.usedBytes} + ${committedBytes}`,
        reservedBytes: sql`greatest(${organizations.reservedBytes} - ${reservation.bytes}, 0)`,
        mediaCount: sql`${organizations.mediaCount} + ${committedMediaCount}`,
        updatedAt: now,
      })
      .where(eq(organizations.id, reservation.organizationId));
    reservation.status = 'committed';
    reservation.bytes = committedBytes;
    reservation.mediaCount = committedMediaCount;
    reservation.finalizedAt = now;
    pendingStorageReservations.delete(reservationId);
    return true;
  });
}

export async function releaseStorageReservation(
  database: Database,
  reservationId: string,
  status: 'released' | 'expired' = 'released',
  now = new Date(),
  fence?: StorageReservationFence,
): Promise<void> {
  const reservation = pendingStorageReservations.get(reservationId);
  if (!reservation || reservation.status !== 'pending') return;
  await database.transaction(async (transaction) => {
    if (fence) {
      const [lease] = await transaction
        .select({ id: resumableUploadSessions.id })
        .from(resumableUploadSessions)
        .where(
          and(
            eq(resumableUploadSessions.id, fence.sessionId),
            eq(resumableUploadSessions.status, 'finalizing'),
            eq(
              resumableUploadSessions.finalizationOwner,
              fence.finalizationOwner,
            ),
            gt(resumableUploadSessions.finalizationLeaseUntil, new Date()),
          ),
        )
        .for('update')
        .limit(1);
      if (!lease) return;
    }
    await transaction.execute(
      sql`select id from organizations where id = ${reservation.organizationId} for update`,
    );
    await transaction
      .update(organizations)
      .set({
        reservedBytes: sql`greatest(${organizations.reservedBytes} - ${reservation.bytes}, 0)`,
        updatedAt: now,
      })
      .where(eq(organizations.id, reservation.organizationId));
    reservation.status = status;
    reservation.finalizedAt = now;
    pendingStorageReservations.delete(reservationId);
  });
}

function sendError(
  reply: {
    code: (status: number) => { send: (body: unknown) => void };
    request: { id: string };
  },
  code: string,
  messageKey: ApiMessageKey,
  statusCode: number,
  details?: Record<string, unknown>,
): void {
  sendLocalizedError(reply as Parameters<typeof sendLocalizedError>[0], {
    status: statusCode,
    code,
    messageKey,
    details,
    requestId: reply.request.id,
  });
}

async function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(hash.digest('hex')));
  });
}

async function backupManifestIsFresh(
  manifestPath = process.env.BACKUP_MANIFEST_PATH ??
    './backups/backup-manifest.json',
  requiredAt?: Date,
): Promise<boolean> {
  try {
    const raw = await readFile(manifestPath, 'utf8');
    const manifest = JSON.parse(raw) as {
      startedAt?: string;
      databaseSnapshotAt?: string;
      mediaSnapshotAt?: string;
      completedAt?: string;
      coverageThroughAt?: string;
      writesQuiesced?: boolean;
      snapshotMode?: string;
      database?: string;
      media?: string;
      databaseSha256?: string;
      mediaSha256?: string;
    };
    const isOnlineHotBackup = manifest.snapshotMode === 'pg-online-hot-backup';
    const isLegacyQuiesced = manifest.snapshotMode === 'soft-delete-retention';
    if (!isOnlineHotBackup && !isLegacyQuiesced) {
      return false;
    }
    if (
      !manifest.completedAt ||
      !manifest.startedAt ||
      !manifest.databaseSnapshotAt ||
      !manifest.database ||
      !manifest.coverageThroughAt ||
      !manifest.databaseSha256
    ) {
      return false;
    }
    const completedAt = Date.parse(manifest.completedAt);
    const startedAt = Date.parse(manifest.startedAt);
    const databaseSnapshotAt = Date.parse(manifest.databaseSnapshotAt);
    const coverageThroughAt = Date.parse(manifest.coverageThroughAt);
    const maxAgeHours = Number(process.env.BACKUP_MAX_AGE_HOURS ?? 24);
    if (
      !Number.isFinite(completedAt) ||
      !Number.isFinite(startedAt) ||
      !Number.isFinite(databaseSnapshotAt) ||
      !Number.isFinite(coverageThroughAt) ||
      startedAt > databaseSnapshotAt ||
      databaseSnapshotAt > completedAt ||
      !Number.isFinite(maxAgeHours) ||
      maxAgeHours <= 0 ||
      completedAt > Date.now() ||
      Date.now() - completedAt > maxAgeHours * 60 * 60 * 1000
    ) {
      return false;
    }
    const backupDirectory = dirname(manifestPath);
    if (isOnlineHotBackup) {
      if (coverageThroughAt !== databaseSnapshotAt) return false;
      if (requiredAt && coverageThroughAt < requiredAt.getTime()) return false;
      const databaseSha256 = await sha256File(
        join(backupDirectory, manifest.database),
      );
      return databaseSha256 === manifest.databaseSha256;
    }

    // 兼容历史停机一致性快照（soft-delete-retention）
    if (
      manifest.writesQuiesced !== true ||
      !manifest.mediaSnapshotAt ||
      !manifest.media ||
      !manifest.mediaSha256
    ) {
      return false;
    }
    const mediaSnapshotAt = Date.parse(manifest.mediaSnapshotAt);
    if (
      !Number.isFinite(mediaSnapshotAt) ||
      databaseSnapshotAt > mediaSnapshotAt ||
      mediaSnapshotAt > completedAt ||
      coverageThroughAt !== mediaSnapshotAt
    ) {
      return false;
    }
    if (requiredAt && coverageThroughAt < requiredAt.getTime()) return false;
    const [databaseSha256, mediaSha256] = await Promise.all([
      sha256File(join(backupDirectory, manifest.database)),
      sha256File(join(backupDirectory, manifest.media)),
    ]);
    return (
      databaseSha256 === manifest.databaseSha256 &&
      mediaSha256 === manifest.mediaSha256
    );
  } catch {
    return false;
  }
}

export async function createRecycleBinItem(
  database: StorageExecutor,
  input: {
    organizationId: string;
    resourceType: 'media' | 'album' | 'product' | 'lead';
    resourceId: string;
    deletedAt: Date;
    purgeAt: Date;
    deletedBy: string | null;
    originalState?: Record<string, unknown>;
  },
): Promise<void> {
  await database
    .insert(recycleBinItems)
    .values({ ...input, originalState: input.originalState ?? {} })
    .onConflictDoUpdate({
      target: [
        recycleBinItems.organizationId,
        recycleBinItems.resourceType,
        recycleBinItems.resourceId,
      ],
      set: {
        deletedAt: input.deletedAt,
        purgeAt: input.purgeAt,
        deletedBy: input.deletedBy,
        originalState: input.originalState ?? {},
        status: 'trashed',
        restoredAt: null,
        purgedAt: null,
        storagePrefix: null,
        cleanupPending: false,
        cleanupError: null,
        version: sql`${recycleBinItems.version} + 1`,
      },
    });
}

async function restoreRecycleItem(
  database: Database,
  storage: StorageAdapter,
  organizationId: string,
  recycleId: string,
  admin: AuthenticatedAdmin,
): Promise<Record<string, unknown> | null> {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`select id from recycle_bin_items where id = ${recycleId} and organization_id = ${organizationId} for update`,
    );
    const [item] = await transaction
      .select()
      .from(recycleBinItems)
      .where(
        and(
          eq(recycleBinItems.id, recycleId),
          eq(recycleBinItems.organizationId, organizationId),
        ),
      )
      .limit(1);
    if (!item) return null;
    if (item.status === 'purged') throw new Error('PURGED');
    if (item.status === 'restored')
      return {
        id: item.resourceId,
        idempotent: true,
        resourceType: item.resourceType,
      };
    if (item.purgeAt <= new Date()) throw new Error('EXPIRED');
    const originalProcessingStatus =
      item.originalState.processingStatus === 'pending' ||
      item.originalState.processingStatus === 'failed' ||
      item.originalState.processingStatus === 'ready'
        ? item.originalState.processingStatus
        : 'ready';
    if (item.resourceType === 'media') {
      const [record] = await transaction
        .select({
          id: media.id,
          storageKey: media.storageKey,
          kind: media.kind,
        })
        .from(media)
        .where(
          and(
            eq(media.id, item.resourceId),
            eq(media.organizationId, organizationId),
          ),
        )
        .limit(1);
      if (!record) throw new Error('GONE');
      if (!(await storage.exists(record.storageKey))) throw new Error('GONE');
      if (record.kind === 'image') {
        const prefix = record.storageKey.slice(
          0,
          record.storageKey.lastIndexOf('/'),
        );
        const [thumbnailExists, mediumExists] = await Promise.all([
          storage.exists(`${prefix}/thumbnail.webp`),
          storage.exists(`${prefix}/medium.webp`),
        ]);
        if (!thumbnailExists || !mediumExists) throw new Error('GONE');
      }
      await transaction
        .update(media)
        .set({
          deletedAt: null,
          publicationStatus: 'archived',
          processingStatus: originalProcessingStatus,
        })
        .where(eq(media.id, record.id));
    } else if (item.resourceType === 'album') {
      const [restored] = await transaction
        .update(albums)
        .set({ deletedAt: null, status: 'archived' })
        .where(
          and(
            eq(albums.id, item.resourceId),
            eq(albums.organizationId, organizationId),
          ),
        )
        .returning({ id: albums.id, organizationId: albums.organizationId });
      if (!restored) throw new Error('GONE');
      await scheduleAlbumExpiration(transaction, {
        albumId: restored.id,
        expiresAt: null,
        organizationId: restored.organizationId,
      });
    } else if (item.resourceType === 'product') {
      const [restored] = await transaction
        .update(products)
        .set({ deletedAt: null, status: 'archived' })
        .where(
          and(
            eq(products.id, item.resourceId),
            eq(products.organizationId, organizationId),
          ),
        )
        .returning({ id: products.id });
      if (!restored) throw new Error('GONE');
    } else if (item.resourceType === 'lead') {
      const [lead] = await transaction
        .select()
        .from(leads)
        .where(
          and(
            eq(leads.id, item.resourceId),
            eq(leads.organizationId, organizationId),
          ),
        )
        .for('update')
        .limit(1);
      if (!lead) throw new Error('GONE');
      let targetActive = false;
      if (lead.targetType === 'album') {
        const [targetAlbum] = await transaction
          .select({ id: albums.id, deletedAt: albums.deletedAt })
          .from(albums)
          .where(
            and(
              eq(albums.id, lead.targetId),
              eq(albums.organizationId, organizationId),
            ),
          )
          .limit(1);
        targetActive = Boolean(targetAlbum && !targetAlbum.deletedAt);
      } else if (lead.targetType === 'product') {
        const [targetProduct] = await transaction
          .select({ id: products.id, deletedAt: products.deletedAt })
          .from(products)
          .where(
            and(
              eq(products.id, lead.targetId),
              eq(products.organizationId, organizationId),
            ),
          )
          .limit(1);
        targetActive = Boolean(targetProduct && !targetProduct.deletedAt);
      }
      if (!targetActive) throw new Error('TARGET_DELETED');
      await transaction
        .update(leads)
        .set({ deletedAt: null, updatedAt: new Date() })
        .where(eq(leads.id, lead.id));
    }
    await transaction
      .update(recycleBinItems)
      .set({
        status: 'restored',
        restoredAt: new Date(),
        version: sql`${recycleBinItems.version} + 1`,
      })
      .where(eq(recycleBinItems.id, item.id));
    await transaction.insert(auditLogs).values({
      organizationId,
      adminUserId: admin.id,
      action: `${item.resourceType}.restore_from_recycle_bin`,
      targetType: item.resourceType,
      targetId: item.resourceId,
      summary: {
        recycleBinId: item.id,
        restoredStatus: item.resourceType === 'lead' ? 'active' : 'archived',
      },
    });
    return {
      id: item.resourceId,
      resourceType: item.resourceType,
      status: item.resourceType === 'lead' ? 'active' : 'archived',
    };
  });
}

export async function markRecycleBinItemRestored(
  database: StorageExecutor,
  organizationId: string,
  resourceType: 'media' | 'album' | 'product',
  resourceId: string,
): Promise<void> {
  await database
    .update(recycleBinItems)
    .set({
      status: 'restored',
      restoredAt: new Date(),
      version: sql`${recycleBinItems.version} + 1`,
    })
    .where(
      and(
        eq(recycleBinItems.organizationId, organizationId),
        eq(recycleBinItems.resourceType, resourceType),
        eq(recycleBinItems.resourceId, resourceId),
        eq(recycleBinItems.status, 'trashed'),
      ),
    );
}

async function purgeRecycleItem(
  database: Database,
  storage: StorageAdapter,
  organizationId: string,
  recycleId: string,
  admin: AuthenticatedAdmin | null,
  now = new Date(),
  edgeConfig?: R2PublicEdgeConfig,
): Promise<Record<string, unknown> | null> {
  const result = await database.transaction(async (transaction) => {
    await transaction.execute(
      sql`select id from recycle_bin_items where id = ${recycleId} and organization_id = ${organizationId} for update`,
    );
    const [item] = await transaction
      .select()
      .from(recycleBinItems)
      .where(
        and(
          eq(recycleBinItems.id, recycleId),
          eq(recycleBinItems.organizationId, organizationId),
        ),
      )
      .limit(1);
    if (!item) return null;
    if (item.status === 'purged')
      return {
        id: item.resourceId,
        idempotent: true,
        resourceType: item.resourceType,
      };
    if (item.status !== 'trashed') throw new Error('RESTORED');
    if (item.purgeAt > now) throw new Error('RETENTION');
    if (!(await backupManifestIsFresh(undefined, item.deletedAt)))
      throw new Error('BACKUP_REQUIRED');

    let mediaRecord: typeof media.$inferSelect | undefined;
    if (item.resourceType === 'media') {
      [mediaRecord] = await transaction
        .select()
        .from(media)
        .where(
          and(
            eq(media.id, item.resourceId),
            eq(media.organizationId, organizationId),
          ),
        )
        .limit(1);
    }
    if (item.resourceType === 'media' && mediaRecord) {
      await transaction.delete(media).where(eq(media.id, mediaRecord.id));
      await transaction
        .update(organizations)
        .set({
          usedBytes: sql`greatest(${organizations.usedBytes} - ${mediaRecord.byteSize}, 0)`,
          mediaCount: sql`greatest(${organizations.mediaCount} - 1, 0)`,
          updatedAt: now,
        })
        .where(eq(organizations.id, organizationId));
    } else if (item.resourceType === 'album') {
      await transaction
        .delete(albums)
        .where(
          and(
            eq(albums.id, item.resourceId),
            eq(albums.organizationId, organizationId),
          ),
        );
    } else if (item.resourceType === 'product') {
      await transaction
        .delete(products)
        .where(
          and(
            eq(products.id, item.resourceId),
            eq(products.organizationId, organizationId),
          ),
        );
    } else if (item.resourceType === 'lead') {
      await transaction
        .delete(leads)
        .where(
          and(
            eq(leads.id, item.resourceId),
            eq(leads.organizationId, organizationId),
          ),
        );
    }
    await transaction
      .update(recycleBinItems)
      .set({
        status: 'purged',
        purgedAt: now,
        storagePrefix: mediaRecord
          ? mediaRecord.storageKey.slice(
              0,
              mediaRecord.storageKey.lastIndexOf('/'),
            )
          : null,
        cleanupPending: Boolean(mediaRecord),
        cleanupError: null,
        version: sql`${recycleBinItems.version} + 1`,
      })
      .where(eq(recycleBinItems.id, item.id));
    await transaction.insert(auditLogs).values({
      organizationId,
      adminUserId: admin?.id,
      action: `${item.resourceType}.purged`,
      targetType: item.resourceType,
      targetId: item.resourceId,
      summary: { actor: admin ? 'admin' : 'system', recycleBinId: item.id },
    });
    return {
      id: item.resourceId,
      resourceType: item.resourceType,
      storagePrefix: mediaRecord
        ? mediaRecord.storageKey.slice(
            0,
            mediaRecord.storageKey.lastIndexOf('/'),
          )
        : null,
    };
  });
  if (result?.storagePrefix) {
    try {
      await storage.deletePrefix(result.storagePrefix);
      await revokePublicPrefixForDeletedMedia({
        storage,
        storagePrefix: result.storagePrefix,
        mediaId: typeof result.id === 'string' ? result.id : undefined,
        r2PublicWorkerOrigin: edgeConfig?.r2PublicWorkerOrigin,
        publicBaseUrl: edgeConfig?.publicBaseUrl,
        cloudflarePurge: edgeConfig?.cloudflarePurge,
      });
      await database
        .update(recycleBinItems)
        .set({
          cleanupPending: false,
          cleanupError: null,
          version: sql`${recycleBinItems.version} + 1`,
        })
        .where(eq(recycleBinItems.id, recycleId));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await database
        .update(recycleBinItems)
        .set({
          cleanupPending: true,
          cleanupError: message.slice(0, 2_000),
          version: sql`${recycleBinItems.version} + 1`,
        })
        .where(eq(recycleBinItems.id, recycleId))
        .catch(() => undefined);
      console.error('media purge storage cleanup failed', {
        recycleId,
        organizationId,
        error: message,
      });
    }
  }
  return result;
}

async function retryPendingStorageCleanup(
  database: Database,
  storage: StorageAdapter,
  now: Date,
  edgeConfig?: R2PublicEdgeConfig,
): Promise<number> {
  const pending = await database
    .select({
      id: recycleBinItems.id,
      organizationId: recycleBinItems.organizationId,
      resourceId: recycleBinItems.resourceId,
      storagePrefix: recycleBinItems.storagePrefix,
    })
    .from(recycleBinItems)
    .where(
      and(
        eq(recycleBinItems.status, 'purged'),
        eq(recycleBinItems.cleanupPending, true),
      ),
    )
    .orderBy(asc(recycleBinItems.purgedAt));
  let completed = 0;
  for (const item of pending) {
    if (!item.storagePrefix) {
      await database
        .update(recycleBinItems)
        .set({
          cleanupPending: false,
          cleanupError: 'Storage prefix is unavailable',
          version: sql`${recycleBinItems.version} + 1`,
        })
        .where(eq(recycleBinItems.id, item.id));
      continue;
    }
    try {
      await storage.deletePrefix(item.storagePrefix);
      await revokePublicPrefixForDeletedMedia({
        storage,
        storagePrefix: item.storagePrefix,
        mediaId: item.resourceId,
        r2PublicWorkerOrigin: edgeConfig?.r2PublicWorkerOrigin,
        publicBaseUrl: edgeConfig?.publicBaseUrl,
        cloudflarePurge: edgeConfig?.cloudflarePurge,
      });
      await database
        .update(recycleBinItems)
        .set({
          cleanupPending: false,
          cleanupError: null,
          version: sql`${recycleBinItems.version} + 1`,
        })
        .where(
          and(
            eq(recycleBinItems.id, item.id),
            eq(recycleBinItems.status, 'purged'),
          ),
        );
      completed += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await database
        .update(recycleBinItems)
        .set({
          cleanupError: message.slice(0, 2_000),
          version: sql`${recycleBinItems.version} + 1`,
        })
        .where(eq(recycleBinItems.id, item.id))
        .catch(() => undefined);
      console.error('pending storage cleanup retry failed', {
        recycleId: item.id,
        organizationId: item.organizationId,
        now,
        error: message,
      });
    }
  }
  return completed;
}

export interface EffectiveUploadLimits {
  maxImageBytes: number;
  maxVideoBytes: number;
  maxUploadBytes: number;
}

/** 结合系统上限、店铺设置与组织配额计算当前生效的媒体单文件大小限制（已取消文件数量限制）。 */
export async function resolveEffectiveUploadLimits(
  database: StorageExecutor,
  organizationId: string,
  systemLimits: { maxUploadBytes?: number },
  entitlement?: OrganizationEntitlementRecord,
): Promise<EffectiveUploadLimits> {
  const resolvedEntitlement =
    entitlement ?? (await ensureOrganizationEntitlement(database, organizationId));
  const rows = await database
    .select({ key: storeSettings.key, value: storeSettings.value })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.organizationId, organizationId),
        inArray(storeSettings.key, ['uploadMaxBytes']),
      ),
    );
  const configured = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const sysBytes =
    systemLimits.maxUploadBytes ?? resolvedEntitlement.singleFileMaxBytes;
  const configuredBytes =
    typeof configured.uploadMaxBytes === 'number' && configured.uploadMaxBytes > 0
      ? configured.uploadMaxBytes
      : sysBytes;
  const maxUploadBytes = Math.min(sysBytes, configuredBytes);
  const maxImageBytes = Math.min(
    maxUploadBytes,
    resolvedEntitlement.singleFileMaxBytes,
  );
  const maxVideoBytes = Math.min(
    maxUploadBytes,
    resolvedEntitlement.singleFileMaxBytes,
    resolvedEntitlement.maxVideoBytes,
  );
  return { maxImageBytes, maxVideoBytes, maxUploadBytes };
}

/** 根据文件扩展名返回当前站点生效的单文件体积上限（图片或视频）。 */
export function resolveLimitForMediaExtension(
  limits: EffectiveUploadLimits,
  extension: string,
): number {
  return extension === '.mp4' ? limits.maxVideoBytes : limits.maxImageBytes;
}

/** 服务端检测到实际接收字节数超过站点允许上限时抛出的防伪造拦截错误。 */
export class UploadSizeExceededError extends Error {
  readonly code = 'UPLOAD_REJECTED' as const;
  readonly limit: number;
  readonly received: number;
  readonly messageKey: ApiMessageKey = 'api.media.fileSizeLimit';
  readonly messageParams: { maxUploadBytes: number };

  constructor(limit: number, received: number) {
    super(tApi('en-US', 'api.media.fileSizeLimit', { maxUploadBytes: limit }));
    this.name = 'UploadSizeExceededError';
    this.limit = limit;
    this.received = received;
    this.messageParams = { maxUploadBytes: limit };
  }
}

export interface StorageLifecycleOptions extends R2PublicEdgeStorageOptions {
  database: Database;
  appOrigin?: string;
  mediaRoot: string;
  maxUploadBytes?: number;
  taskQueue?: TaskQueue;
}

export function registerStorageLifecycleRoutes(
  app: FastifyInstance,
  options: StorageLifecycleOptions,
): void {
  const storage = options.storage ?? new LocalStorageAdapter(options.mediaRoot);
  const appOrigin = requireTrustedAppOrigin(options.appOrigin);

  app.get('/api/v1/admin/storage/usage', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'storage.read',
    );
    if (!admin) return;
    const snapshot = await storageSnapshot(
      options.database,
      admin.organizationId!,
    );
    const uploadLimits = await resolveEffectiveUploadLimits(
      options.database,
      admin.organizationId!,
      {
        maxUploadBytes: options.maxUploadBytes,
      },
      snapshot.entitlement,
    );
    reply.send({
      data: {
        ...snapshot,
        uploadLimits,
      },
    });
  });

  app.get('/api/v1/admin/storage/recycle-bin', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'storage.read',
    );
    if (!admin) return;
    const query = request.query as { status?: string };
    const status = ['trashed', 'restored', 'purged'].includes(
      query.status ?? '',
    )
      ? (query.status as 'trashed' | 'restored' | 'purged')
      : undefined;
    const rows = await options.database
      .select()
      .from(recycleBinItems)
      .where(
        and(
          eq(recycleBinItems.organizationId, admin.organizationId!),
          status ? eq(recycleBinItems.status, status) : undefined,
        ),
      )
      .orderBy(desc(recycleBinItems.deletedAt))
      .limit(500);

    if (rows.length === 0) {
      reply.send({ data: [] });
      return;
    }

    const albumIds = rows
      .filter((r) => r.resourceType === 'album')
      .map((r) => r.resourceId);
    const productIds = rows
      .filter((r) => r.resourceType === 'product')
      .map((r) => r.resourceId);
    const mediaIds = rows
      .filter((r) => r.resourceType === 'media')
      .map((r) => r.resourceId);
    const leadIds = rows
      .filter((r) => r.resourceType === 'lead')
      .map((r) => r.resourceId);

    const [albumRows, albumItemCounts, productRows, mediaRows, leadRows] =
      await Promise.all([
        albumIds.length > 0
          ? options.database
              .select({
                id: albums.id,
                title: albums.title,
                slug: albums.slug,
                status: albums.status,
                coverMediaId: albums.coverMediaId,
              })
              .from(albums)
              .where(
                and(
                  eq(albums.organizationId, admin.organizationId!),
                  inArray(albums.id, albumIds),
                ),
              )
          : [],
        albumIds.length > 0
          ? options.database
              .select({
                albumId: albumItems.albumId,
                count: sql<number>`count(*)::int`,
              })
              .from(albumItems)
              .where(inArray(albumItems.albumId, albumIds))
              .groupBy(albumItems.albumId)
          : [],
        productIds.length > 0
          ? options.database
              .select({
                id: products.id,
                name: products.name,
                slug: products.slug,
                status: products.status,
                coverMediaId: products.coverMediaId,
                priceAmount: productVariants.priceAmount,
                currency: productVariants.currency,
              })
              .from(products)
              .leftJoin(
                productVariants,
                and(
                  eq(productVariants.productId, products.id),
                  eq(productVariants.isDefault, true),
                ),
              )
              .where(
                and(
                  eq(products.organizationId, admin.organizationId!),
                  inArray(products.id, productIds),
                ),
              )
          : [],
        mediaIds.length > 0
          ? options.database
              .select({
                id: media.id,
                originalName: media.originalName,
                kind: media.kind,
                byteSize: media.byteSize,
                folderId: media.folderId,
                folderName: taxonomies.name,
              })
              .from(media)
              .leftJoin(taxonomies, eq(media.folderId, taxonomies.id))
              .where(
                and(
                  eq(media.organizationId, admin.organizationId!),
                  inArray(media.id, mediaIds),
                ),
              )
          : [],
        leadIds.length > 0
          ? options.database
              .select({
                id: leads.id,
                targetType: leads.targetType,
                targetId: leads.targetId,
                name: leads.name,
                contact: leads.contact,
                status: leads.status,
              })
              .from(leads)
              .where(
                and(
                  eq(leads.organizationId, admin.organizationId!),
                  inArray(leads.id, leadIds),
                ),
              )
          : [],
      ]);

    const leadTargetAlbumIds = leadRows
      .filter((l) => l.targetType === 'album')
      .map((l) => l.targetId);
    const leadTargetProductIds = leadRows
      .filter((l) => l.targetType === 'product')
      .map((l) => l.targetId);

    const [leadTargetAlbums, leadTargetProducts] = await Promise.all([
      leadTargetAlbumIds.length > 0
        ? options.database
            .select({
              id: albums.id,
              title: albums.title,
              deletedAt: albums.deletedAt,
            })
            .from(albums)
            .where(
              and(
                eq(albums.organizationId, admin.organizationId!),
                inArray(albums.id, leadTargetAlbumIds),
              ),
            )
        : [],
      leadTargetProductIds.length > 0
        ? options.database
            .select({
              id: products.id,
              name: products.name,
              deletedAt: products.deletedAt,
            })
            .from(products)
            .where(
              and(
                eq(products.organizationId, admin.organizationId!),
                inArray(products.id, leadTargetProductIds),
              ),
            )
        : [],
    ]);

    const albumMap = new Map(albumRows.map((a) => [a.id, a]));
    const albumCountMap = new Map(
      albumItemCounts.map((c) => [c.albumId, Number(c.count) || 0]),
    );
    const productMap = new Map(productRows.map((p) => [p.id, p]));
    const mediaMap = new Map(mediaRows.map((m) => [m.id, m]));
    const leadMap = new Map(leadRows.map((l) => [l.id, l]));
    const leadTargetAlbumMap = new Map(leadTargetAlbums.map((a) => [a.id, a]));
    const leadTargetProductMap = new Map(
      leadTargetProducts.map((p) => [p.id, p]),
    );

    const enriched = rows.map((row) => {
      const state = (row.originalState || {}) as Record<string, unknown>;
      const deletedByName =
        (typeof state.deletedByName === 'string' && state.deletedByName) || null;

      if (row.resourceType === 'album') {
        const album = albumMap.get(row.resourceId);
        const displayName =
          album?.title ||
          (typeof state.title === 'string' ? state.title : row.resourceId);
        const itemCount = albumCountMap.get(row.resourceId) ?? null;
        return {
          ...row,
          displayName,
          source: 'album',
          sourceDetail:
            itemCount !== null ? `${itemCount}` : null,
          coverMediaId:
            album?.coverMediaId ||
            (typeof state.coverMediaId === 'string' ? state.coverMediaId : null),
          deletedByName,
          details: {
            originalStatus:
              (typeof state.status === 'string' ? state.status : null) ||
              album?.status ||
              null,
            slug:
              album?.slug ||
              (typeof state.slug === 'string' ? state.slug : null),
            itemCount,
          },
        };
      }

      if (row.resourceType === 'product') {
        const product = productMap.get(row.resourceId);
        const displayName =
          product?.name ||
          (typeof state.name === 'string' ? state.name : row.resourceId);
        return {
          ...row,
          displayName,
          source: 'product',
          sourceDetail:
            product?.priceAmount !== undefined && product?.priceAmount !== null
              ? `${product.currency || 'CNY'} ${product.priceAmount}`
              : typeof state.priceAmount === 'number'
                ? `${state.currency || 'CNY'} ${state.priceAmount}`
                : null,
          coverMediaId:
            product?.coverMediaId ||
            (typeof state.coverMediaId === 'string' ? state.coverMediaId : null),
          deletedByName,
          details: {
            originalStatus:
              (typeof state.status === 'string' ? state.status : null) ||
              product?.status ||
              null,
            slug:
              product?.slug ||
              (typeof state.slug === 'string' ? state.slug : null),
            priceAmount:
              product?.priceAmount ??
              (typeof state.priceAmount === 'number' ? state.priceAmount : null),
            currency:
              product?.currency ??
              (typeof state.currency === 'string' ? state.currency : null),
          },
        };
      }

      if (row.resourceType === 'lead') {
        const lead = leadMap.get(row.resourceId);
        const targetType =
          lead?.targetType ||
          (typeof state.targetType === 'string' ? state.targetType : null);
        const targetId =
          lead?.targetId ||
          (typeof state.targetId === 'string' ? state.targetId : null);
        const targetAlbum =
          targetType === 'album' && targetId
            ? leadTargetAlbumMap.get(targetId)
            : undefined;
        const targetProduct =
          targetType === 'product' && targetId
            ? leadTargetProductMap.get(targetId)
            : undefined;
        const targetActive =
          targetType === 'album'
            ? Boolean(targetAlbum && !targetAlbum.deletedAt)
            : targetType === 'product'
              ? Boolean(targetProduct && !targetProduct.deletedAt)
              : false;
        const targetTitle =
          targetAlbum?.title ||
          targetProduct?.name ||
          (typeof state.targetTitle === 'string' ? state.targetTitle : null);
        const displayName =
          lead?.name ||
          lead?.contact ||
          (typeof state.name === 'string' && state.name) ||
          (typeof state.contact === 'string' && state.contact) ||
          row.resourceId;
        return {
          ...row,
          displayName,
          source: 'lead',
          sourceDetail: targetTitle || targetType,
          coverMediaId: null,
          deletedByName,
          recoverable: Boolean(lead && targetActive),
          unrecoverableReason:
            lead && targetActive ? null : 'target_deleted',
          details: {
            originalStatus:
              (typeof state.status === 'string' ? state.status : null) ||
              lead?.status ||
              null,
            targetType,
            targetId,
            targetTitle,
          },
        };
      }

      const m = mediaMap.get(row.resourceId);
      const displayName =
        m?.originalName ||
        (typeof state.originalName === 'string' ? state.originalName : row.resourceId);
      return {
        ...row,
        displayName,
        source: 'media',
        sourceDetail:
          m?.folderName ||
          (typeof state.folderName === 'string' ? state.folderName : null),
        coverMediaId: row.resourceId,
        deletedByName,
        details: {
          kind: m?.kind || (typeof state.kind === 'string' ? state.kind : 'image'),
          byteSize:
            m?.byteSize !== undefined
              ? m.byteSize
              : typeof state.byteSize === 'number'
                ? state.byteSize
                : null,
          folderName:
            m?.folderName ||
            (typeof state.folderName === 'string' ? state.folderName : null),
        },
      };
    });

    reply.send({ data: enriched });
  });

  app.post(
    '/api/v1/admin/storage/recycle-bin/:id/restore',
    async (request, reply) => {
      if (!assertTrustedOrigin(request, reply, appOrigin)) return;
      const admin = await requirePermission(
        request,
        reply,
        options.database,
        'storage.restore',
      );
      if (!admin) return;
      const id = parseUuidParam((request.params as { id?: string }).id);
      if (!id) {
        sendError(reply, 'VALIDATION_ERROR', 'api.storage.invalidRecycleId', 400);
        return;
      }
      try {
        const restored = await restoreRecycleItem(
          options.database,
          storage,
          admin.organizationId!,
          id,
          admin,
        );
        if (!restored) {
          sendError(reply, 'NOT_FOUND', 'api.storage.recycleNotFound', 404);
          return;
        }
        reply.send({ data: restored });
      } catch (error) {
        const code = error instanceof Error ? error.message : 'GONE';
        sendError(
          reply,
          code === 'PURGED' || code === 'GONE' || code === 'EXPIRED'
            ? 'GONE'
            : 'CONFLICT',
          'api.storage.recycleNotRestorable',
          code === 'PURGED' || code === 'GONE' || code === 'EXPIRED'
            ? 410
            : 409,
        );
      }
    },
  );

  app.post(
    '/api/v1/admin/storage/recycle-bin/:id/purge',
    async (request, reply) => {
      if (!assertTrustedOrigin(request, reply, appOrigin)) return;
      const admin = await requirePermission(
        request,
        reply,
        options.database,
        'storage.purge',
      );
      if (!admin) return;
      const id = parseUuidParam((request.params as { id?: string }).id);
      if (!id) {
        sendError(reply, 'VALIDATION_ERROR', 'api.storage.invalidRecycleId', 400);
        return;
      }
      try {
        const purged = await purgeRecycleItem(
          options.database,
          storage,
          admin.organizationId!,
          id,
          admin,
          undefined,
          {
            r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
            publicBaseUrl: options.publicBaseUrl,
            cloudflarePurge: options.cloudflarePurge,
          },
        );
        if (!purged) {
          sendError(reply, 'NOT_FOUND', 'api.storage.recycleNotFound', 404);
          return;
        }
        reply.send({ data: purged });
      } catch (error) {
        const code = error instanceof Error ? error.message : 'CONFLICT';
        const status =
          code === 'RETENTION' ? 409 : code === 'BACKUP_REQUIRED' ? 412 : 409;
        sendError(reply, code, 'api.storage.recycleCannotPurgeYet', status);
      }
    },
  );
}

const IDEMPOTENCY_PURGE_BATCH_SIZE = 2000;

/** 分批清理已过期的 API 幂等缓存记录，避免大表全量删除引发长锁或整型计数溢出。 */
export async function cleanupExpiredIdempotencyRecords(
  database: Database,
  now = new Date(),
  execute = true,
): Promise<number> {
  if (!execute) {
    const [row] = await database
      .select({ count: sql<string | number>`count(*)` })
      .from(apiIdempotencyRecords)
      .where(lte(apiIdempotencyRecords.expiresAt, now));
    return Number(row?.count ?? 0);
  }
  const cutoffIso = now.toISOString();
  let totalDeleted = 0;
  while (true) {
    const rows = await database.execute(
      sql`WITH victim AS (
        SELECT ${apiIdempotencyRecords.scope}, ${apiIdempotencyRecords.idempotencyKey}
        FROM ${apiIdempotencyRecords}
        WHERE ${apiIdempotencyRecords.expiresAt} <= ${cutoffIso}::timestamptz
        LIMIT ${IDEMPOTENCY_PURGE_BATCH_SIZE}
        FOR UPDATE SKIP LOCKED
      ),
      deleted AS (
        DELETE FROM ${apiIdempotencyRecords} AS target
        USING victim
        WHERE target.scope = victim.scope
          AND target.idempotency_key = victim.idempotency_key
          AND target.expires_at <= ${cutoffIso}::timestamptz
        RETURNING 1
      )
      SELECT
        (SELECT count(*) FROM victim) AS victim_count,
        (SELECT count(*) FROM deleted) AS deleted_count`,
    );
    const firstRow = rows[0] as
      | {
          victim_count?: string | number;
          deleted_count?: string | number;
        }
      | undefined;
    const victimCount = Number(firstRow?.victim_count ?? 0);
    const deletedCount = Number(firstRow?.deleted_count ?? 0);
    totalDeleted += deletedCount;
    if (victimCount < IDEMPOTENCY_PURGE_BATCH_SIZE) {
      break;
    }
  }
  return totalDeleted;
}

async function runLifecycleJobUnlocked(
  database: Database,
  options: {
    mediaRoot: string;
    now?: Date;
    execute?: boolean;
    taskQueue?: TaskQueue;
  } & R2PublicEdgeStorageOptions,
): Promise<{
  expiredReservations: number;
  expiredResumableUploads: number;
  expiredIdempotencyRecords: number;
  purgedItems: number;
}> {
  const now = options.now ?? new Date();
  const execute = options.execute ?? true;
  const storage = options.storage ?? new LocalStorageAdapter(options.mediaRoot);
  const expiredResumableUploads = await cleanupResumableUploads(
    database,
    storage,
    options.mediaRoot,
    now,
    execute,
  );
  const expiredIdempotencyRecords = await cleanupExpiredIdempotencyRecords(
    database,
    now,
    execute,
  );
  const expiredReservations = 0;
  const edgeConfig: R2PublicEdgeConfig = {
    r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
    publicBaseUrl: options.publicBaseUrl,
    cloudflarePurge: options.cloudflarePurge,
  };
  if (execute) {
    await retryPendingStorageCleanup(database, storage, now, edgeConfig);
  }
  const dueItems = await database
    .select({
      id: recycleBinItems.id,
      organizationId: recycleBinItems.organizationId,
    })
    .from(recycleBinItems)
    .where(
      and(
        eq(recycleBinItems.status, 'trashed'),
        lte(recycleBinItems.purgeAt, now),
      ),
    )
    .orderBy(asc(recycleBinItems.purgeAt));
  let purgedItems = 0;
  if (execute && (await backupManifestIsFresh())) {
    for (const item of dueItems) {
      try {
        const purged = await purgeRecycleItem(
          database,
          storage,
          item.organizationId,
          item.id,
          null,
          now,
          edgeConfig,
        );
        if (purged) {
          purgedItems += 1;
        }
      } catch (error) {
        // 清理失败保留回收项，下一次任务可重试。
        console.error('recycle-bin purge failed', {
          recycleId: item.id,
          organizationId: item.organizationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  return {
    expiredReservations,
    expiredResumableUploads,
    expiredIdempotencyRecords,
    purgedItems,
  };
}

export async function runLifecycleJob(
  database: Database,
  options: R2PublicEdgeStorageOptions & {
    mediaRoot: string;
    now?: Date;
    execute?: boolean;
    taskQueue?: TaskQueue;
  },
): Promise<{
  expiredReservations: number;
  expiredResumableUploads: number;
  expiredIdempotencyRecords: number;
  purgedItems: number;
}> {
  const lockName = 'album-commerce:s7-04:lifecycle';
  const [lock] = await database.execute(
    sql`select pg_try_advisory_lock(hashtext(${lockName})) as locked`,
  );
  if (!lock?.locked) {
    return {
      expiredReservations: 0,
      expiredResumableUploads: 0,
      expiredIdempotencyRecords: 0,
      purgedItems: 0,
    };
  }
  try {
    return await runLifecycleJobUnlocked(database, options);
  } finally {
    await database.execute(
      sql`select pg_advisory_unlock(hashtext(${lockName}))`,
    );
  }
}
