import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, mkdir, open, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import multipart from '@fastify/multipart';
import { ZipArchive } from 'archiver';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

import {
  albumItems,
  albums,
  auditLogs,
  entityTaxonomies,
  media,
  organizations,
  productMedia,
  productVariants,
  products,
  recycleBinItems,
  resumableUploadSessions,
  storeSettings,
  taskQueueTasks,
  taxonomies,
} from '../db/schema.js';
import {
  calculatePerceptualHash,
  createImageExportVariants,
  createImageVariants,
  isCurrentPerceptualHash,
  mediaSimilarityMatch,
  perceptualSimilarity,
  readImageMetadata,
} from '../infra/image-processing.js';
import type { Database } from '../infra/database.js';
import {
  LocalizedAppError,
  extractLocalizedErrorMeta,
  sendLocalizedError,
  type ApiMessageKey,
} from '../i18n/index.js';
import { hasPrivateAlbumAccess } from './private-album-shares.js';
import { albumNotExpired } from './album-lifecycle.js';
import {
  LocalResumableUploadStore,
  type UploadCompletionContext,
  type ResumableUploadStore,
} from '../infra/resumable-upload.js';
import { LocalStorageAdapter, type StorageAdapter } from '../infra/storage.js';
import { serveStorageObjectWithRange } from '../infra/http-range.js';
import {
  syncMediaPublicEdgeVisibility,
  toPublicEdgeKey,
  type R2PublicEdgeStorageOptions,
} from '../infra/r2-public-media.js';
import type { TaskQueue } from '../infra/task-queue.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import {
  approvalOperationSchema,
  assertTrustedOrigin,
  requireApprovedOperation,
  requirePermission,
  requireTrustedAppOrigin,
} from './auth.js';
import {
  assertStorageCapacity,
  createRecycleBinItem,
  finalizeStorageReservation,
  purgeAtFrom,
  releaseStorageReservation,
  reserveStorage,
  ensureOrganizationEntitlement,
  ensureStorageUsage,
  resolveEffectiveUploadLimits,
  resolveLimitForMediaExtension,
  StorageLimitError,
  UploadSizeExceededError,
} from './storage-lifecycle.js';
import { isFeatureEnabled } from './settings.js';
import { parseUuidParam } from './validation-helpers.js';
import { registerMediaResumableRoutes } from './media-resumable-routes.js';
import { registerMediaTaxonomyRoutes } from './media-taxonomy-routes.js';

const EXPECTED_SHARP_FORMAT: Record<string, string> = {
  '.jpeg': 'jpeg',
  '.jpg': 'jpeg',
  '.png': 'png',
  '.webp': 'webp',
};

const VALID_MP4_BRANDS = new Set([
  'isom',
  'iso2',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
  'M4A ',
  'qt  ',
  'dash',
]);

/** 仅读取文件前 N 字节魔数头，避免把整份大文件读入 Node 堆内存触发 OOM。 */
async function readFileHeaderBytes(
  filePath: string,
  maxBytes = 64,
): Promise<Buffer> {
  const handle = await open(filePath, 'r');
  const buffer = Buffer.alloc(maxBytes);
  try {
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** 校验证照魔数头与容器特征，拦截脚本木马/SVG/HTML 伪装上传。 */
function assertValidMediaHeader(
  header: Buffer,
  extension: AllowedExtension,
  declaredMime: string,
): void {
  const signature = detectSignature(header.subarray(0, 16));
  if (signature !== declaredMime) {
    throw new LocalizedAppError('api.media.invalidSignature');
  }
  const lowerSnippet = header.toString('utf8').toLowerCase();
  if (
    lowerSnippet.includes('<?php') ||
    lowerSnippet.includes('<script') ||
    lowerSnippet.includes('<svg') ||
    lowerSnippet.includes('<html')
  ) {
    throw new LocalizedAppError('api.media.disallowedMarkup');
  }
  if (extension === '.mp4') {
    const majorBrand = header.subarray(8, 12).toString('ascii');
    if (header.length < 12 || !VALID_MP4_BRANDS.has(majorBrand)) {
      throw new LocalizedAppError('api.media.invalidMp4Brand');
    }
  }
}

const allowedFiles = {
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
} as const;

const mediaExportSchema = z
  .object({
    mediaIds: z.array(z.uuid()).min(1).max(100),
    watermarkText: z.string().trim().min(1).max(100).optional(),
  })
  .strict();
const mediaListQuerySchema = z
  .object({
    ids: z.string().trim().max(4000).optional(),
    q: z.string().trim().max(120).optional(),
    folderId: z.uuid().optional(),
    publicationStatus: z.enum(['draft', 'published', 'archived']).optional(),
    sort: z.enum(['manual', 'name', 'newest']).default('manual'),
  })
  .strict();
const mediaSimilaritySchema = z
  .object({
    mediaId: z.uuid(),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .strict();
const publicImageSearchMaxBytes = 5 * 1024 * 1024;
const publicImageSearchMimeTypes = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const publicImageSearchExtensions = new Set(['.jpeg', '.jpg', '.png', '.webp']);
type AllowedExtension = keyof typeof allowedFiles;

async function createMediaExportArchive(
  outputPath: string,
  entries: Array<{ path: string; name: string }>,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const archive = new ZipArchive({ zlib: { level: 0 } });
    const output = createWriteStream(outputPath);
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      archive.abort();
      output.destroy();
      reject(error);
    };
    archive.once('error', fail);
    archive.once('warning', fail);
    output.once('error', fail);
    output.once('close', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    archive.pipe(output);
    for (const entry of entries) archive.file(entry.path, { name: entry.name });
    void archive.finalize().catch(fail);
  });
}

export interface MediaOptions extends R2PublicEdgeStorageOptions {
  database: Database;
  appOrigin?: string;
  maxUploadBytes: number;
  mediaRoot: string;
  resumableUploads?: ResumableUploadStore;
  taskQueue?: TaskQueue;
  r2PresignedUrlTtlSeconds?: number;
}

import { canonicalPublicOrganizationId } from './public-organization.js';

export function extensionFor(filename: string): AllowedExtension | null {
  const extension = extname(basename(filename)).toLowerCase();
  return extension in allowedFiles ? (extension as AllowedExtension) : null;
}

export function detectSignature(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return 'video/mp4';
  }
  return null;
}

async function sha256ForFile(path: string): Promise<string> {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    digest.update(chunk);
  }
  return digest.digest('hex');
}

function dto(
  row: typeof media.$inferSelect,
  tags: Array<{ id: string; name: string }> = [],
) {
  return {
    id: row.id,
    storageKey: row.storageKey,
    originalName: row.originalName,
    copyText: row.copyText,
    folderId: row.folderId,
    publicationStatus: row.publicationStatus,
    sortOrder: row.sortOrder,
    tags,
    mimeType: row.mimeType,
    kind: row.kind,
    byteSize: row.byteSize,
    width: row.width,
    height: row.height,
    processingStatus: row.processingStatus,
    processingError: row.processingError,
    createdAt: row.createdAt,
  };
}

async function indexMediaHash(
  storage: Pick<StorageAdapter, 'openRead'>,
  record: Pick<typeof media.$inferSelect, 'storageKey'>,
): Promise<string> {
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), 'album-commerce-similarity-'),
  );
  const temporaryPath = join(temporaryDirectory, 'original');
  try {
    await pipeline(
      storage.openRead(record.storageKey),
      createWriteStream(temporaryPath),
    );
    return await calculatePerceptualHash(temporaryPath);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function tryIndexMediaHash(
  storage: Pick<StorageAdapter, 'openRead'>,
  record: Pick<typeof media.$inferSelect, 'storageKey'>,
): Promise<string | null> {
  try {
    return await indexMediaHash(storage, record);
  } catch {
    return null;
  }
}

async function cleanupStoragePrefix(
  storage: StorageAdapter,
  prefix: string,
  taskQueue?: TaskQueue,
  organizationId = 'system',
): Promise<void> {
  try {
    await storage.deletePrefix(prefix);
  } catch (error) {
    if (!taskQueue) throw error;
    await taskQueue.enqueue({
      idempotencyKey: `storage-cleanup:${prefix}`,
      kind: 'upload',
      organizationId,
      payload: {
        error:
          error instanceof Error ? error.message : 'Storage cleanup failed',
        prefix,
        task: 'storage-cleanup',
      },
    });
  }
}

function mediaIdFromStorageKey(key: string): string {
  const segments = key.split('/');
  const mediaId = segments[1];
  if (
    segments.length !== 3 ||
    segments[0] !== 'media' ||
    !/^[0-9a-f-]{36}$/.test(mediaId ?? '') ||
    !segments[2]?.startsWith('original.')
  ) {
    throw new LocalizedAppError('api.media.uploadKeyInvalid');
  }
  return mediaId!;
}

function resumableProcessingMarker(sessionId: string): string {
  return `resumable:${sessionId}`;
}

async function assertResumableFinalizationOwner(
  database: Database,
  context: UploadCompletionContext['session'],
): Promise<void> {
  if (!context.finalizationOwner) {
    throw new LocalizedAppError('api.media.finalizationOwnerRequired');
  }
  const now = new Date();
  const [lease] = await database
    .select({ id: resumableUploadSessions.id })
    .from(resumableUploadSessions)
    .where(
      and(
        eq(resumableUploadSessions.id, context.id),
        eq(resumableUploadSessions.status, 'finalizing'),
        eq(
          resumableUploadSessions.finalizationOwner,
          context.finalizationOwner,
        ),
        gt(resumableUploadSessions.finalizationLeaseUntil, now),
      ),
    )
    .limit(1);
  if (!lease) throw new LocalizedAppError('api.media.finalizationLeaseLost');
}

async function putStorageIfMissing(
  storage: StorageAdapter,
  input: Parameters<StorageAdapter['put']>[0],
): Promise<void> {
  if (await storage.exists(input.key)) return;
  try {
    await storage.put(input);
  } catch (error) {
    if (!(await storage.exists(input.key))) throw error;
  }
}

async function readResumableReservationId(
  database: Database,
  sessionId: string,
): Promise<string | null> {
  const [row] = await database
    .select({ reservationId: resumableUploadSessions.reservationId })
    .from(resumableUploadSessions)
    .where(eq(resumableUploadSessions.id, sessionId))
    .limit(1);
  return row?.reservationId ?? null;
}

async function setResumableReservationId(
  database: Database,
  sessionId: string,
  reservationId: string | null,
): Promise<void> {
  await database
    .update(resumableUploadSessions)
    .set({ reservationId, updatedAt: new Date() })
    .where(eq(resumableUploadSessions.id, sessionId));
}

async function abortResumableMedia(
  database: Database,
  storage: StorageAdapter,
  taskQueue: TaskQueue | undefined,
  session: UploadCompletionContext['session'],
): Promise<void> {
  const mediaId = mediaIdFromStorageKey(session.key);
  const [pending] = await database
    .select({
      id: media.id,
      organizationId: media.organizationId,
      storageKey: media.storageKey,
    })
    .from(media)
    .where(
      and(
        eq(media.id, mediaId),
        eq(media.organizationId, session.organizationId),
        eq(media.processingStatus, 'pending'),
        eq(media.processingError, resumableProcessingMarker(session.id)),
      ),
    )
    .limit(1);
  if (!pending) return;
  await cleanupStoragePrefix(
    storage,
    pending.storageKey.slice(0, pending.storageKey.lastIndexOf('/')),
    taskQueue,
    pending.organizationId,
  );
  const reservationId = await readResumableReservationId(database, session.id);
  if (reservationId) {
    await releaseStorageReservation(database, reservationId);
    await setResumableReservationId(database, session.id, null);
  }
  await database.delete(media).where(eq(media.id, pending.id));
}

/** 创建流式字节计数拦截器：只要传输字节超出上限立即中断流，防止伪造请求写满磁盘。 */
export function createByteLimitTransform(maxBytes: number): Transform {
  let received = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      received += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(String(chunk));
      if (received > maxBytes) {
        callback(new UploadSizeExceededError(maxBytes, received));
        return;
      }
      callback(null, chunk);
    },
  });
}

async function prepareResumableMedia(
  database: Database,
  context: UploadCompletionContext,
  storage?: StorageAdapter,
  taskQueue?: TaskQueue,
  systemLimits: { maxUploadBytes?: number } = {},
): Promise<void> {
  await context.assertOwner();
  const extension = extensionFor(context.session.originalName);
  if (!extension) throw new LocalizedAppError('api.media.fileTypeNotAllowed');
  const kind = extension === '.mp4' ? 'video' : 'image';
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), 'album-commerce-resumable-'),
  );
  const temporaryPath = join(temporaryDirectory, `input${extension}`);
  try {
    await pipeline(context.openRead(), createWriteStream(temporaryPath));
    const sourceStat = await stat(temporaryPath);
    if (sourceStat.size !== context.bytes) {
      throw new LocalizedAppError('api.media.byteCountMismatch');
    }
    const header = await readFileHeaderBytes(temporaryPath, 64);
    assertValidMediaHeader(header, extension, allowedFiles[extension]);
    const digest = await sha256ForFile(temporaryPath);
    if (digest !== context.sha256) throw new LocalizedAppError('api.media.checksumMismatch');
    const metadata =
      kind === 'image'
        ? await readImageMetadata(temporaryPath)
        : { width: 0, height: 0 };
    if (
      kind === 'image' &&
      'format' in metadata &&
      metadata.format !== EXPECTED_SHARP_FORMAT[extension]
    ) {
      throw new LocalizedAppError('api.media.imageExtMismatch');
    }
    const variantsDirectory = join(temporaryDirectory, 'variants');
    let storageBytes = sourceStat.size;
    if (kind === 'image') {
      await mkdir(variantsDirectory, { recursive: true });
      await createImageVariants(temporaryPath, variantsDirectory);
      const [thumbnail, medium] = await Promise.all([
        stat(join(variantsDirectory, 'thumbnail.webp')),
        stat(join(variantsDirectory, 'medium.webp')),
      ]);
      storageBytes += thumbnail.size + medium.size;
    }
    const entitlement = await ensureOrganizationEntitlement(
      database,
      context.session.organizationId,
    );
    const effectiveLimits = await resolveEffectiveUploadLimits(
      database,
      context.session.organizationId,
      systemLimits,
      entitlement,
    );
    const effectiveLimit = resolveLimitForMediaExtension(effectiveLimits, extension);
    if (sourceStat.size > effectiveLimit) {
      throw new UploadSizeExceededError(effectiveLimit, sourceStat.size);
    }
    const singleFileLimit =
      kind === 'video'
        ? Math.min(entitlement.singleFileMaxBytes, entitlement.maxVideoBytes)
        : entitlement.singleFileMaxBytes;
    if (storageBytes > singleFileLimit) {
      throw new StorageLimitError(
        kind === 'video'
          ? 'VIDEO_FILE_LIMIT_EXCEEDED'
          : 'SINGLE_FILE_LIMIT_EXCEEDED',
        'Upload exceeds the membership single-file limit',
        { limit: singleFileLimit, requested: storageBytes },
      );
    }
    const mediaId = mediaIdFromStorageKey(context.session.key);
    const processingMarker = resumableProcessingMarker(context.session.id);
    const reservationFence = context.session.finalizationOwner
      ? {
          sessionId: context.session.id,
          finalizationOwner: context.session.finalizationOwner,
        }
      : undefined;
    const [sameDigest] = await database
      .select()
      .from(media)
      .where(
        and(
          eq(media.organizationId, context.session.organizationId),
          eq(media.sha256, digest),
        ),
      )
      .limit(1);
    if (sameDigest && sameDigest.id !== mediaId) {
      if (sameDigest.deletedAt) {
        throw new LocalizedAppError('api.media.inRecycleBin');
      }
      if (sameDigest.processingStatus === 'ready') {
        await context.assertOwner();
        context.session.key = sameDigest.storageKey;
        return;
      }
      if (sameDigest.processingStatus === 'failed') {
        const [stale] = await database
          .delete(media)
          .where(
            and(
              eq(media.id, sameDigest.id),
              eq(media.processingStatus, 'failed'),
            ),
          )
          .returning({ storageKey: media.storageKey });
        if (!stale) throw new LocalizedAppError('api.media.uploadAlreadyInProgress');
        if (storage) {
          await cleanupStoragePrefix(
            storage,
            stale.storageKey.slice(0, stale.storageKey.lastIndexOf('/')),
            taskQueue,
            context.session.organizationId,
          );
        }
      } else {
        throw new LocalizedAppError('api.media.uploadAlreadyInProgress');
      }
    }
    const [existing] = await database
      .select()
      .from(media)
      .where(
        and(
          eq(media.id, mediaId),
          eq(media.organizationId, context.session.organizationId),
        ),
      )
      .limit(1);
    if (existing) {
      if (existing.deletedAt) {
        throw new LocalizedAppError('api.media.inRecycleBin');
      }
      if (existing.sha256 !== digest) {
        throw new LocalizedAppError('api.media.sessionConflict');
      }
      if (existing.processingStatus === 'ready' && !existing.deletedAt) {
        await context.assertOwner();
        return;
      }
      if (existing.processingStatus !== 'pending') {
        throw new LocalizedAppError('api.media.uploadAlreadyInProgress');
      }
      const prevReservationId = await readResumableReservationId(
        database,
        context.session.id,
      );
      if (existing.processingError !== processingMarker && prevReservationId) {
        await releaseStorageReservation(
          database,
          prevReservationId,
          'released',
          new Date(),
          reservationFence,
        ).catch(() => undefined);
      }
      const reservation = await reserveStorage(
        database,
        {
          organizationId: context.session.organizationId,
          bytes: existing.byteSize,
          mediaCount: 1,
          idempotencyKey: `resumable:${context.session.id}`,
        },
        reservationFence,
      );
      await setResumableReservationId(
        database,
        context.session.id,
        reservation.id,
      );
      await database.transaction(async (transaction) => {
        const [lease] = await transaction
          .select({ id: resumableUploadSessions.id })
          .from(resumableUploadSessions)
          .where(
            and(
              eq(resumableUploadSessions.id, context.session.id),
              eq(resumableUploadSessions.status, 'finalizing'),
              eq(
                resumableUploadSessions.finalizationOwner,
                context.session.finalizationOwner!,
              ),
              gt(resumableUploadSessions.finalizationLeaseUntil, new Date()),
            ),
          )
          .for('update')
          .limit(1);
        if (!lease) throw new LocalizedAppError('api.media.finalizationLeaseLost');
        const [updated] = await transaction
          .update(media)
          .set({
            processingError: processingMarker,
          })
          .where(eq(media.id, existing.id))
          .returning({ id: media.id });
        if (!updated) throw new LocalizedAppError('api.resumable.completeFailed');
      });
      return;
    }
    let reservationId: string | undefined;
    try {
      await context.assertOwner();
      const reservation = await reserveStorage(
        database,
        {
          organizationId: context.session.organizationId,
          bytes: storageBytes,
          mediaCount: 1,
          idempotencyKey: `resumable:${context.session.id}`,
        },
        reservationFence,
      );
      reservationId = reservation.id;
      await setResumableReservationId(
        database,
        context.session.id,
        reservation.id,
      );
      await context.assertOwner();
      const [created] = await database.transaction(async (transaction) => {
        const [lease] = await transaction
          .select({ id: resumableUploadSessions.id })
          .from(resumableUploadSessions)
          .where(
            and(
              eq(resumableUploadSessions.id, context.session.id),
              eq(resumableUploadSessions.status, 'finalizing'),
              eq(
                resumableUploadSessions.finalizationOwner,
                context.session.finalizationOwner!,
              ),
              gt(resumableUploadSessions.finalizationLeaseUntil, new Date()),
            ),
          )
          .for('update')
          .limit(1);
        if (!lease) throw new LocalizedAppError('api.media.finalizationLeaseLost');
        return transaction
          .insert(media)
          .values({
            id: mediaId,
            organizationId: context.session.organizationId,
            storageKey: context.session.key,
            originalName: basename(context.session.originalName),
            mimeType: allowedFiles[extension],
            kind,
            byteSize: storageBytes,
            width: metadata.width,
            height: metadata.height,
            sha256: digest,
            processingError: processingMarker,
            processingStatus: 'pending',
          })
          .returning();
      });
      if (!created) throw new LocalizedAppError('api.resumable.completeFailed');
    } catch (error) {
      if (reservationId)
        await releaseStorageReservation(
          database,
          reservationId,
          'released',
          new Date(),
          reservationFence,
        ).catch(() => undefined);
      const [duplicate] = await database
        .select()
        .from(media)
        .where(
          and(
            eq(media.organizationId, context.session.organizationId),
            eq(media.sha256, digest),
          ),
        )
        .limit(1);
      if (duplicate?.deletedAt) {
        throw new LocalizedAppError('api.media.inRecycleBin');
      }
      if (duplicate?.processingStatus === 'ready') {
        context.session.key = duplicate.storageKey;
        return;
      }
      throw error;
    }
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

async function finalizeResumableMedia(
  database: Database,
  storage: StorageAdapter,
  taskQueue: TaskQueue | undefined,
  session: UploadCompletionContext['session'],
  result: { key: string; bytes: number; sha256: string },
): Promise<typeof media.$inferSelect> {
  await assertResumableFinalizationOwner(database, session);
  const extension = extensionFor(session.originalName);
  if (!extension) throw new LocalizedAppError('api.media.fileTypeNotAllowed');
  const mediaId = mediaIdFromStorageKey(result.key);
  const finalizationOwner = session.finalizationOwner;
  if (!finalizationOwner) {
    throw new LocalizedAppError('api.media.finalizationOwnerRequired');
  }
  const [record] = await database
    .select()
    .from(media)
    .where(
      and(
        eq(media.id, mediaId),
        eq(media.organizationId, session.organizationId),
      ),
    )
    .limit(1);
  if (!record) throw new LocalizedAppError('api.resumable.completeFailed');
  const pendingReservationId = await readResumableReservationId(
    database,
    session.id,
  );
  if (record.processingStatus === 'ready' && !record.deletedAt) {
    if (pendingReservationId) {
      const finalized = await finalizeStorageReservation(
        database,
        pendingReservationId,
        record.byteSize,
        1,
        new Date(),
        { sessionId: session.id, finalizationOwner },
      );
      await setResumableReservationId(database, session.id, null);
      if (!finalized) throw new LocalizedAppError('api.media.storageReservationExpired');
    }
    return record;
  }
  if (record.kind === 'video') {
    if (!taskQueue) throw new LocalizedAppError('api.media.videoQueueUnavailable');
    await assertResumableFinalizationOwner(database, session);
    const [pending] = await database
      .update(media)
      .set({ processingError: null })
      .where(
        and(
          eq(media.id, record.id),
          eq(media.organizationId, session.organizationId),
          eq(media.processingStatus, 'pending'),
        ),
      )
      .returning();
    if (!pending) throw new LocalizedAppError('api.resumable.completeFailed');
    let responseRecord = pending;
    try {
      await taskQueue.enqueue({
        idempotencyKey: `video-transcode:${record.id}`,
        kind: 'transcode',
        organizationId: record.organizationId,
        payload: { mediaId: record.id, task: 'video' },
      });
    } catch (error) {
      const [failed] = await database
        .update(media)
        .set({
          processingError:
            error instanceof Error
              ? error.message.slice(0, 500)
              : 'Video processing queue is unavailable',
          processingStatus: 'failed',
        })
        .where(eq(media.id, record.id))
        .returning();
      responseRecord = failed ?? pending;
    }
    if (pendingReservationId) {
      const finalized = await finalizeStorageReservation(
        database,
        pendingReservationId,
        record.byteSize,
        1,
        new Date(),
        { sessionId: session.id, finalizationOwner },
      );
      await setResumableReservationId(database, session.id, null);
      if (!finalized) throw new LocalizedAppError('api.media.storageReservationExpired');
    }
    return responseRecord;
  }
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), 'album-commerce-resumable-finalize-'),
  );
  const temporaryPath = join(temporaryDirectory, `input${extension}`);
  try {
    await pipeline(
      storage.openRead(result.key),
      createWriteStream(temporaryPath),
    );
    const fileStat = await stat(temporaryPath);
    const header = await readFileHeaderBytes(temporaryPath, 64);
    if ((await sha256ForFile(temporaryPath)) !== result.sha256) {
      throw new LocalizedAppError('api.media.checksumMismatch');
    }
    assertValidMediaHeader(header, extension, record.mimeType);
    const variantsDirectory = join(temporaryDirectory, 'variants');
    let storageBytes = fileStat.size;
    let perceptualHash: string | null = null;
    if (record.kind === 'image') {
      await mkdir(variantsDirectory, { recursive: true });
      await createImageVariants(temporaryPath, variantsDirectory);
      perceptualHash = await calculatePerceptualHash(temporaryPath);
      const [thumbnail, medium] = await Promise.all([
        stat(join(variantsDirectory, 'thumbnail.webp')),
        stat(join(variantsDirectory, 'medium.webp')),
      ]);
      storageBytes += thumbnail.size + medium.size;
      const prefix = result.key.slice(0, result.key.lastIndexOf('/'));
      await assertResumableFinalizationOwner(database, session);
      await putStorageIfMissing(storage, {
        key: `${prefix}/thumbnail.webp`,
        body: createReadStream(join(variantsDirectory, 'thumbnail.webp')),
        contentLength: thumbnail.size,
        contentType: 'image/webp',
      });
      await assertResumableFinalizationOwner(database, session);
      await putStorageIfMissing(storage, {
        key: `${prefix}/medium.webp`,
        body: createReadStream(join(variantsDirectory, 'medium.webp')),
        contentLength: medium.size,
        contentType: 'image/webp',
      });
    }
    if (storageBytes !== record.byteSize) {
      throw new LocalizedAppError('api.media.byteCountMismatch');
    }
    await assertResumableFinalizationOwner(database, session);
    const now = new Date();
    const leaseNow = now.toISOString();
    const [ready] = await database
      .update(media)
      .set({
        processingStatus: 'ready',
        processingError: null,
        ...(perceptualHash ? { perceptualHash } : {}),
      })
      .where(
        and(
          eq(media.id, record.id),
          eq(media.organizationId, session.organizationId),
          eq(media.processingStatus, 'pending'),
          sql`exists (
              select 1
              from resumable_upload_sessions
              where id = ${session.id}
                and status = 'finalizing'
                and finalization_owner = ${finalizationOwner}
                and finalization_lease_until > ${leaseNow}::timestamptz
            )`,
        ),
      )
      .returning();
    const [latest] = ready
      ? [ready]
      : await database
          .select()
          .from(media)
          .where(eq(media.id, record.id))
          .limit(1);
    const committed = latest;
    if (
      !committed ||
      (committed.processingStatus !== 'ready' && !committed.deletedAt)
    ) {
      throw new LocalizedAppError('api.media.finalizationLeaseLost');
    }
    const committedReservationId = await readResumableReservationId(
      database,
      session.id,
    );
    if (committedReservationId) {
      await assertResumableFinalizationOwner(database, session);
      const finalized = await finalizeStorageReservation(
        database,
        committedReservationId,
        storageBytes,
        1,
        now,
        { sessionId: session.id, finalizationOwner },
      );
      await setResumableReservationId(database, session.id, null);
      if (!finalized) throw new LocalizedAppError('api.media.storageReservationExpired');
    }
    return committed;
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

function sendMediaUploadError(
  reply: FastifyReply,
  error: unknown,
  requestId: string,
): void {
  if (error instanceof UploadSizeExceededError) {
    sendLocalizedError(reply, {
      status: 413,
      code: error.code,
      messageKey: error.messageKey,
      params: error.messageParams,
      details: { limit: error.limit, received: error.received },
      requestId,
    });
    return;
  }
  if (error instanceof Error && error.message === 'MEDIA_RESTORE_EXPIRED') {
    sendLocalizedError(reply, {
      status: 410,
      code: 'GONE',
      messageKey: 'api.storage.recycleNotRestorable',
      requestId,
    });
    return;
  }
  if (error instanceof StorageLimitError) {
    sendLocalizedError(reply, {
      status: 409,
      code: error.code,
      messageKey: error.messageKey,
      details: error.details,
      requestId,
    });
    return;
  }
  const errorMeta = extractLocalizedErrorMeta(error);
  if (errorMeta.messageKey === 'api.media.uploadAlreadyInProgress') {
    sendLocalizedError(reply, {
      status: 409,
      code: 'MEDIA_UPLOAD_IN_PROGRESS',
      messageKey: 'api.media.uploadAlreadyInProgress',
      params: errorMeta.messageParams,
      requestId,
    });
    return;
  }
  sendLocalizedError(reply, {
    status: 400,
    code: 'UPLOAD_REJECTED',
    messageKey: errorMeta.messageKey ?? 'api.media.uploadRejected',
    params: errorMeta.messageParams,
    requestId,
  });
}

export function mediaUrl(
  id: string,
  variant: 'original' | 'thumbnail' | 'medium' = 'medium',
): string {
  return `/media/${encodeURIComponent(id)}/${variant}`;
}

const mediaPreflightSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            sha256: z.string().regex(/^[0-9a-f]{64}$/),
            byteSize: z.number().int().positive(),
            originalName: z.string().trim().min(1).max(255),
            mimeType: z.string().trim().max(120).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();

/** 统一为新建或回收站恢复的视频媒资入队转码任务，队列不可用时将状态收敛为 failed 避免假就绪。 */
export async function enqueueVideoTranscodeTask(input: {
  database: Database;
  taskQueue: TaskQueue | undefined;
  organizationId: string;
  mediaRecord: typeof media.$inferSelect;
  idempotencyKey: string;
}): Promise<typeof media.$inferSelect> {
  try {
    if (!input.taskQueue) {
      throw new Error('Video processing queue is unavailable');
    }
    await input.taskQueue.enqueue({
      idempotencyKey: input.idempotencyKey,
      kind: 'transcode',
      organizationId: input.organizationId,
      payload: { mediaId: input.mediaRecord.id, task: 'video' },
    });
    return input.mediaRecord;
  } catch (error) {
    const [failed] = await input.database
      .update(media)
      .set({
        processingError:
          error instanceof Error
            ? error.message.slice(0, 500)
            : 'Video processing queue is unavailable',
        processingStatus: 'failed',
      })
      .where(eq(media.id, input.mediaRecord.id))
      .returning();
    return failed ?? input.mediaRecord;
  }
}

export function registerMediaRoutes(
  app: FastifyInstance,
  options: MediaOptions,
): void {
  const appOrigin = requireTrustedAppOrigin(options.appOrigin);
  const storage: StorageAdapter =
    options.storage ?? new LocalStorageAdapter(options.mediaRoot);
  const resumableUploads =
    options.resumableUploads ??
    new LocalResumableUploadStore(
      join(options.mediaRoot, '.uploads'),
      storage,
      options.database,
    );
  app.register(multipart, {
    limits: {
      fileSize: options.maxUploadBytes,
    },
  });

  app.post('/api/v1/public/products/image-search', async (request, reply) => {
    if (
      !assertTrustedOrigin(
        request,
        reply,
        appOrigin,
      )
    )
      return;
    if (!enforceRequestRate(request, reply, 'public-image-search', 20, 60_000))
      return;

    const sendInputError = (messageKey: ApiMessageKey, status = 400): void => {
      sendLocalizedError(reply, {
        status,
        code: 'INVALID_IMAGE_SEARCH_INPUT',
        messageKey,
        requestId: request.id,
      });
    };

    let upload;
    let sourceHash: string;
    try {
      upload = await request.file({
        limits: { files: 1, fileSize: publicImageSearchMaxBytes },
      });
      if (!upload || upload.fieldname !== 'image') {
        sendInputError('api.media.searchChooseImage');
        return;
      }
      const bytes = await upload.toBuffer();
      if (
        upload.file.truncated ||
        bytes.byteLength > publicImageSearchMaxBytes
      ) {
        sendInputError('api.media.searchImageTooLarge', 413);
        return;
      }
      if (!publicImageSearchMimeTypes.has(upload.mimetype)) {
        sendInputError('api.media.searchImageType', 415);
        return;
      }
      if (
        !publicImageSearchExtensions.has(extname(upload.filename).toLowerCase())
      ) {
        sendInputError('api.media.searchImageType', 415);
        return;
      }
      const signature = detectSignature(bytes.subarray(0, 16));
      const metadata = await readImageMetadata(bytes);
      const decodedMime =
        metadata.format === 'jpeg'
          ? 'image/jpeg'
          : metadata.format === 'png'
            ? 'image/png'
            : metadata.format === 'webp'
              ? 'image/webp'
              : null;
      if (signature !== upload.mimetype || decodedMime !== upload.mimetype) {
        sendInputError('api.media.searchImageFormatMismatch', 415);
        return;
      }
      sourceHash = await calculatePerceptualHash(bytes);
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'FST_REQ_FILE_TOO_LARGE'
      ) {
        sendInputError('api.media.searchImageTooLarge', 413);
        return;
      }
      sendInputError('api.media.searchImageDecodeFailed', 415);
      return;
    }

    const organizationId = await canonicalPublicOrganizationId(
      options.database,
    );
    if (!organizationId) {
      reply.send({ data: { items: [] } });
      return;
    }

    const candidateRows = await options.database
      .select({
        mediaId: media.id,
        mediaHash: media.perceptualHash,
        mediaStorageKey: media.storageKey,
        productId: products.id,
        productName: products.name,
        productSlug: products.slug,
        productSummary: products.summary,
        priceAmount: productVariants.priceAmount,
        currency: productVariants.currency,
        availability: productVariants.availability,
      })
      .from(media)
      .innerJoin(productMedia, eq(productMedia.mediaId, media.id))
      .innerJoin(products, eq(products.id, productMedia.productId))
      .leftJoin(
        productVariants,
        and(
          eq(productVariants.productId, products.id),
          eq(productVariants.isDefault, true),
        ),
      )
      .innerJoin(albumItems, eq(albumItems.productId, products.id))
      .innerJoin(albums, eq(albums.id, albumItems.albumId))
      .where(
        and(
          eq(media.organizationId, organizationId),
          eq(media.kind, 'image'),
          eq(media.processingStatus, 'ready'),
          eq(media.publicationStatus, 'published'),
          isNotNull(media.perceptualHash),
          isNull(media.deletedAt),
          eq(products.organizationId, organizationId),
          eq(products.status, 'published'),
          isNull(products.deletedAt),
          eq(albumItems.itemType, 'product'),
          eq(albums.organizationId, organizationId),
          eq(albums.status, 'published'),
          albumNotExpired(),
          eq(albums.visibility, 'public'),
          isNull(albums.deletedAt),
        ),
      )
      .limit(200);

    const candidates = new Map<string, (typeof candidateRows)[number]>();
    for (const row of candidateRows) {
      candidates.set(`${row.productId}:${row.mediaId}`, row);
    }

    const bestByProduct = new Map<
      string,
      { row: (typeof candidateRows)[number]; similarity: number }
    >();
    for (const row of candidates.values()) {
      // 公开图搜仅比对已建索引的感知哈希，避免请求期同步解码原图引发 CPU/内存放大
      if (!isCurrentPerceptualHash(row.mediaHash)) continue;
      const similarity = perceptualSimilarity(sourceHash, row.mediaHash);
      if (similarity < 0.55) continue;
      const current = bestByProduct.get(row.productId);
      if (!current || similarity > current.similarity) {
        bestByProduct.set(row.productId, { row, similarity });
      }
    }

    const ranked = Array.from(bestByProduct.values())
      .sort(
        (left, right) =>
          right.similarity - left.similarity ||
          left.row.productId.localeCompare(right.row.productId),
      )
      .slice(0, 20);

    const items = ranked.map(({ row, similarity }) => ({
      product: {
        id: row.productId,
        name: row.productName,
        slug: row.productSlug,
        summary: row.productSummary,
        priceAmount: row.priceAmount,
        currency: row.currency,
        availability: row.availability,
      },
      image: {
        thumbnailUrl: mediaUrl(row.mediaId, 'thumbnail'),
        mediumUrl: mediaUrl(row.mediaId, 'medium'),
      },
      similarity: Number(similarity.toFixed(4)),
    }));

    reply.send({ data: { items } });
  });

  app.get('/media/:id/:variant', async (request, reply) => {
    const rawParams = request.params as {
      id?: string;
      variant?: string;
    };
    const id = parseUuidParam(rawParams.id);
    const variant = rawParams.variant;
    if (!id || !['original', 'thumbnail', 'medium'].includes(variant ?? '')) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.notFound',
        requestId: request.id,
      });
      return;
    }
    const organizationId = await canonicalPublicOrganizationId(
      options.database,
    );
    if (!organizationId) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.notFound',
        requestId: request.id,
      });
      return;
    }
    const [record] = await options.database
      .select()
      .from(media)
      .where(
        and(
          eq(media.id, id),
          eq(media.organizationId, organizationId),
          isNull(media.deletedAt),
          eq(media.publicationStatus, 'published'),
          eq(media.processingStatus, 'ready'),
        ),
      )
      .limit(1);
    if (!record) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.notFound',
        requestId: request.id,
      });
      return;
    }
    const [albumRows, productRows] = await Promise.all([
      options.database
        .select({
          id: albums.id,
          allowDownload: albums.allowDownload,
          visibility: albums.visibility,
        })
        .from(albums)
        .leftJoin(albumItems, eq(albumItems.albumId, albums.id))
        .where(
          and(
            eq(albums.status, 'published'),
            albumNotExpired(),
            eq(albums.organizationId, organizationId),
            eq(albums.organizationId, record.organizationId),
            isNull(albums.deletedAt),
            or(eq(albumItems.mediaId, id), eq(albums.coverMediaId, id)),
          ),
        ),
      options.database
        .select({
          id: products.id,
          albumId: albums.id,
          visibility: albums.visibility,
        })
        .from(products)
        .leftJoin(productMedia, eq(productMedia.productId, products.id))
        .innerJoin(albumItems, eq(albumItems.productId, products.id))
        .innerJoin(albums, eq(albumItems.albumId, albums.id))
        .where(
          and(
            eq(products.status, 'published'),
            eq(products.organizationId, record.organizationId),
            isNull(products.deletedAt),
            eq(albums.status, 'published'),
            albumNotExpired(),
            eq(albums.organizationId, organizationId),
            eq(albums.organizationId, record.organizationId),
            isNull(albums.deletedAt),
            or(eq(products.coverMediaId, id), eq(productMedia.mediaId, id)),
          ),
        ),
    ]);
    const albumAccess = [];
    let privateShareAccess = false;
    for (const album of albumRows) {
      if (album.visibility === 'public') {
        albumAccess.push(album);
      } else if (
        await hasPrivateAlbumAccess(options.database, request, album.id)
      ) {
        privateShareAccess = true;
        albumAccess.push({ ...album, allowDownload: false });
      }
    }
    const productAccess = [];
    for (const product of productRows) {
      if (product.visibility === 'public') {
        productAccess.push(product);
      } else if (
        await hasPrivateAlbumAccess(options.database, request, product.albumId)
      ) {
        privateShareAccess = true;
        productAccess.push(product);
      }
    }
    let isStoreLogo = false;
    if (!albumAccess.length && !productAccess.length) {
      if (variant !== 'original') {
        const [logoSetting] = await options.database
          .select({ value: storeSettings.value })
          .from(storeSettings)
          .where(
            and(
              eq(storeSettings.organizationId, record.organizationId),
              eq(storeSettings.key, 'logoUrl'),
            ),
          )
          .limit(1);
        isStoreLogo =
          typeof logoSetting?.value === 'string' &&
          logoSetting.value.trim().startsWith(`/media/${id}/`);
      }
      if (!isStoreLogo) {
        sendLocalizedError(reply, {
          status: 404,
          code: 'NOT_FOUND',
          messageKey: 'api.media.notFound',
          requestId: request.id,
        });
        return;
      }
    }
    if (
      variant === 'original' &&
      (privateShareAccess ||
        (record.kind !== 'video' &&
          !albumAccess.some((row) => row.allowDownload)))
    ) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.downloadDisabled',
        requestId: request.id,
      });
      return;
    }
    if (
      variant === 'original' &&
      !(await isFeatureEnabled(options.database, organizationId, 'downloads'))
    ) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.downloadDisabled',
        requestId: request.id,
      });
      return;
    }
    const prefix = record.storageKey.slice(
      0,
      record.storageKey.lastIndexOf('/'),
    );
    const key =
      record.kind === 'video'
        ? variant === 'thumbnail'
          ? `${prefix}/poster.webp`
          : `${prefix}/video.mp4`
        : variant === 'original'
          ? record.storageKey
          : `${prefix}/${variant}.webp`;
    const contentType =
      record.kind === 'video'
        ? variant === 'thumbnail'
          ? 'image/webp'
          : 'video/mp4'
        : variant === 'original'
          ? record.mimeType
          : 'image/webp';
    const hasPublicAccess =
      isStoreLogo ||
      albumAccess.some((row) => row.visibility === 'public') ||
      productAccess.some((row) => row.visibility === 'public');
    const cacheControl =
      !hasPublicAccess || privateShareAccess
        ? 'private, no-store'
        : 'public, max-age=31536000, immutable';

    if (storage.getSignedUrl) {
      if (!(await storage.exists(key))) {
        sendLocalizedError(reply, {
          status: 404,
          code: 'NOT_FOUND',
          messageKey: 'api.media.variantNotFound',
          requestId: request.id,
        });
        return;
      }
      const workerOrigin = options.r2PublicWorkerOrigin
        ?.trim()
        .replace(/\/+$/, '');
      if (hasPublicAccess && variant !== 'original' && workerOrigin) {
        const publicKey = toPublicEdgeKey(key);
        if (!(await storage.exists(publicKey)) && storage.copyObject) {
          await storage.copyObject(key, publicKey, contentType);
        }
        return reply
          .code(302)
          .header('cache-control', 'public, max-age=300')
          .header('x-content-type-options', 'nosniff')
          .redirect(`${workerOrigin}/${publicKey}`);
      }
      const signedUrl = await storage.getSignedUrl(key, {
        expiresInSeconds: options.r2PresignedUrlTtlSeconds ?? 120,
        responseContentType: contentType,
        responseCacheControl: 'private, no-store',
      });
      return reply
        .code(302)
        .header('cache-control', 'private, no-store')
        .header('vary', 'Cookie')
        .header('referrer-policy', 'no-referrer')
        .header('x-content-type-options', 'nosniff')
        .redirect(signedUrl);
    }

    const served = await serveStorageObjectWithRange(request, reply, {
      storage,
      key,
      contentType,
      cacheControl,
    });
    if (!served) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.variantNotFound',
        requestId: request.id,
      });
      return;
    }
    return reply;
  });

  app.post('/api/v1/admin/media', async (request, reply) => {
    if (
      !assertTrustedOrigin(
        request,
        reply,
        appOrigin,
      )
    )
      return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.write',
    );
    if (!admin) return;
    if (
      !enforceRequestRate(request, reply, 'media-upload', 60, 60_000, admin.id, {
        keyBy: 'subject',
      })
    )
      return;

    const entitlement = await ensureOrganizationEntitlement(
      options.database,
      admin.organizationId!,
    );
    const effectiveLimits = await resolveEffectiveUploadLimits(
      options.database,
      admin.organizationId!,
      {
        maxUploadBytes: options.maxUploadBytes,
      },
      entitlement,
    );
    const { maxUploadBytes } = effectiveLimits;

    const uploaded = [];
    try {
      for await (const file of request.files({
        limits: {
          fileSize: maxUploadBytes,
        },
      })) {
        const extension = extensionFor(file.filename);
        if (!extension || file.mimetype !== allowedFiles[extension]) {
          file.file.resume();
          sendLocalizedError(reply, {
            status: 400,
            code: 'UPLOAD_REJECTED',
            messageKey: 'api.media.mimeMismatch',
            requestId: request.id,
          });
          return;
        }
        const effectiveFileLimit = resolveLimitForMediaExtension(
          effectiveLimits,
          extension,
        );

        const temporaryDirectory = await mkdtemp(
          join(tmpdir(), 'album-commerce-upload-'),
        );
        const temporaryPath = join(temporaryDirectory, `input${extension}`);
        let reservationId: string | undefined;
        let createdId: string | undefined;
        let directoryKey: string | undefined;
        try {
          await pipeline(
            file.file,
            createByteLimitTransform(effectiveFileLimit),
            createWriteStream(temporaryPath),
          );
          if (file.file.truncated) {
            throw new UploadSizeExceededError(
              effectiveFileLimit,
              effectiveFileLimit + 1,
            );
          }
          const uploadedStat = await stat(temporaryPath);
          if (uploadedStat.size <= 0) {
            throw new Error('Uploaded file must not be empty');
          }
          if (uploadedStat.size > effectiveFileLimit) {
            throw new UploadSizeExceededError(
              effectiveFileLimit,
              uploadedStat.size,
            );
          }
        const header = await readFileHeaderBytes(temporaryPath, 64);
        assertValidMediaHeader(header, extension, allowedFiles[extension]);
        const digest = await sha256ForFile(temporaryPath);
        const [existing] = await options.database
          .select()
          .from(media)
          .where(
            and(
              eq(media.sha256, digest),
              eq(media.organizationId, admin.organizationId!),
            ),
          )
          .limit(1);
        if (
          existing &&
          !existing.deletedAt &&
          existing.processingStatus === 'ready'
        ) {
          uploaded.push(dto(existing));
          continue;
        }
        if (existing && !existing.deletedAt) {
          if (existing.processingStatus === 'pending') {
            throw new LocalizedAppError('api.media.uploadAlreadyInProgress');
          }
          const [stale] = await options.database
            .delete(media)
            .where(
              and(
                eq(media.id, existing.id),
                eq(media.processingStatus, 'failed'),
              ),
            )
            .returning({ storageKey: media.storageKey });
          if (!stale) throw new LocalizedAppError('api.media.uploadAlreadyInProgress');
          await cleanupStoragePrefix(
            storage,
            stale.storageKey.slice(0, stale.storageKey.lastIndexOf('/')),
            options.taskQueue,
            admin.organizationId!,
          );
        }

        if (existing?.deletedAt && existing.processingStatus === 'pending') {
          throw new LocalizedAppError('api.media.uploadAlreadyInProgress');
        }

        const kind = extension === '.mp4' ? 'video' : 'image';
        if (kind === 'video' && !options.taskQueue) {
          throw new LocalizedAppError('api.media.videoQueueUnavailable');
        }
        const metadata =
          kind === 'image'
            ? await readImageMetadata(temporaryPath)
            : { width: 0, height: 0 };
        if (
          kind === 'image' &&
          'format' in metadata &&
          metadata.format !== EXPECTED_SHARP_FORMAT[extension]
        ) {
          throw new LocalizedAppError('api.media.imageExtMismatch');
        }
        const variantsDirectory = join(temporaryDirectory, 'variants');
        let storageBytes = uploadedStat.size;
        let variantSizes: { thumbnail: number; medium: number } | undefined;
        let perceptualHash: string | null = null;
        if (kind === 'image') {
          await mkdir(variantsDirectory, { recursive: true });
          try {
            await createImageVariants(temporaryPath, variantsDirectory);
            perceptualHash = await calculatePerceptualHash(temporaryPath);
            const [thumbnail, medium] = await Promise.all([
              stat(join(variantsDirectory, 'thumbnail.webp')),
              stat(join(variantsDirectory, 'medium.webp')),
            ]);
            variantSizes = { medium: medium.size, thumbnail: thumbnail.size };
            storageBytes += thumbnail.size + medium.size;
          } catch (processingError) {
            const failedId = randomUUID();
            const message =
              processingError instanceof Error
                ? processingError.message.slice(0, 500)
                : 'Image processing failed';
            const [failed] = await options.database
              .insert(media)
              .values({
                id: failedId,
                organizationId: admin.organizationId!,
                storageKey: `media/${failedId}/original${extension}`,
                originalName: basename(file.filename),
                mimeType: allowedFiles[extension],
                kind,
                byteSize: uploadedStat.size,
                width: metadata.width,
                height: metadata.height,
                sha256: digest,
                processingStatus: 'failed',
                processingError: message,
              })
              .returning();
            if (!failed) {
              throw new Error('MEDIA_PROCESSING_FAILURE_RECORD_FAILED', {
                cause: processingError,
              });
            }
            uploaded.push(dto(failed));
            continue;
          }
        }
        const singleFileLimit =
          kind === 'video'
            ? Math.min(
                entitlement.singleFileMaxBytes,
                entitlement.maxVideoBytes,
              )
            : entitlement.singleFileMaxBytes;
        if (storageBytes > singleFileLimit) {
          throw new StorageLimitError(
            kind === 'video'
              ? 'VIDEO_FILE_LIMIT_EXCEEDED'
              : 'SINGLE_FILE_LIMIT_EXCEEDED',
            'Upload exceeds the membership single-file limit',
            { limit: singleFileLimit, requested: storageBytes },
          );
        }
        await assertStorageCapacity(
          options.database,
          admin.organizationId!,
          existing?.deletedAt
            ? Math.max(0, storageBytes - existing.byteSize)
            : storageBytes,
          kind,
        );
        if (existing?.deletedAt) {
          const byteDelta = storageBytes - existing.byteSize;
          const storagePrefix = existing.storageKey.slice(
            0,
            existing.storageKey.lastIndexOf('/'),
          );
          const stagedPrefix = `media/${randomUUID()}`;
          directoryKey = stagedPrefix;
          const stagedOriginalKey = `${stagedPrefix}/original${extension}`;
          const [restored] = await options.database.transaction(
            async (transaction) => {
              await transaction.execute(
                sql`select id from recycle_bin_items where organization_id = ${admin.organizationId!} and resource_type = 'media' and resource_id = ${existing.id} for update`,
              );
              const [recycle] = await transaction
                .select({
                  status: recycleBinItems.status,
                  purgeAt: recycleBinItems.purgeAt,
                })
                .from(recycleBinItems)
                .where(
                  and(
                    eq(recycleBinItems.organizationId, admin.organizationId!),
                    eq(recycleBinItems.resourceType, 'media'),
                    eq(recycleBinItems.resourceId, existing.id),
                  ),
                )
                .limit(1);
              if (
                !recycle ||
                recycle.status !== 'trashed' ||
                recycle.purgeAt <= new Date()
              ) {
                throw new Error('MEDIA_RESTORE_EXPIRED');
              }
              await ensureStorageUsage(transaction, admin.organizationId!);
              await transaction.execute(
                sql`select id from organizations where id = ${admin.organizationId!} for update`,
              );
              const currentUsage = await ensureStorageUsage(
                transaction,
                admin.organizationId!,
              );
              const currentEntitlement = await ensureOrganizationEntitlement(
                transaction,
                admin.organizationId!,
              );
              const quotaDelta = Math.max(0, byteDelta);
              if (
                currentUsage.usedBytes +
                  currentUsage.reservedBytes +
                  quotaDelta >
                currentEntitlement.storageQuotaBytes
              ) {
                throw new StorageLimitError(
                  'STORAGE_QUOTA_EXCEEDED',
                  'Upload exceeds the membership storage quota',
                  {
                    quota: currentEntitlement.storageQuotaBytes,
                    used: currentUsage.usedBytes,
                    reserved: currentUsage.reservedBytes,
                    requested: quotaDelta,
                  },
                );
              }
              const [updated] = await transaction
                .update(media)
                .set({
                  deletedAt: null,
                  processingStatus: kind === 'image' ? 'ready' : 'pending',
                  processingError: null,
                  originalName: basename(file.filename),
                  mimeType: allowedFiles[extension],
                  storageKey: stagedOriginalKey,
                  byteSize: storageBytes,
                  kind,
                  width: metadata.width,
                  height: metadata.height,
                  perceptualHash,
                })
                .where(
                  and(eq(media.id, existing.id), isNotNull(media.deletedAt)),
                )
                .returning();
              if (!updated) throw new Error('MEDIA_RESTORE_EXPIRED');
              await storage.put({
                key: stagedOriginalKey,
                body: createReadStream(temporaryPath),
                contentLength: uploadedStat.size,
                contentType: allowedFiles[extension],
              });
              if (kind === 'image') {
                await storage.put({
                  key: `${stagedPrefix}/thumbnail.webp`,
                  body: createReadStream(
                    join(variantsDirectory, 'thumbnail.webp'),
                  ),
                  contentLength: variantSizes!.thumbnail,
                  contentType: 'image/webp',
                });
                await storage.put({
                  key: `${stagedPrefix}/medium.webp`,
                  body: createReadStream(
                    join(variantsDirectory, 'medium.webp'),
                  ),
                  contentLength: variantSizes!.medium,
                  contentType: 'image/webp',
                });
              }
              if (byteDelta !== 0) {
                await transaction
                  .update(organizations)
                  .set({
                    usedBytes: sql`${organizations.usedBytes} + ${byteDelta}`,
                    updatedAt: new Date(),
                  })
                  .where(eq(organizations.id, admin.organizationId!));
              }
              await transaction
                .update(recycleBinItems)
                .set({
                  status: 'restored',
                  restoredAt: new Date(),
                  version: sql`${recycleBinItems.version} + 1`,
                })
                .where(
                  and(
                    eq(recycleBinItems.organizationId, admin.organizationId!),
                    eq(recycleBinItems.resourceType, 'media'),
                    eq(recycleBinItems.resourceId, existing.id),
                    eq(recycleBinItems.status, 'trashed'),
                  ),
                );
              await transaction.insert(auditLogs).values({
                organizationId: admin.organizationId,
                adminUserId: admin.id,
                action: 'media.restore_from_duplicate_upload',
                targetType: 'media',
                targetId: existing.id,
                summary: { byteDelta },
              });
              return [updated] as const;
            },
          );
          await cleanupStoragePrefix(
            storage,
            storagePrefix,
            options.taskQueue,
            admin.organizationId!,
          );
          const restoredRecord = restored ?? existing;
          const responseRecord =
            kind === 'video'
              ? await enqueueVideoTranscodeTask({
                  database: options.database,
                  taskQueue: options.taskQueue,
                  organizationId: admin.organizationId!,
                  mediaRecord: restoredRecord,
                  // 恢复场景使用带新前缀的幂等键，避免命中该 mediaId 首次上传时的已完成转码任务
                  idempotencyKey: `video-transcode:${existing.id}:${stagedPrefix}`,
                })
              : restoredRecord;
          uploaded.push(dto(responseRecord));
          continue;
        }

        const reservation = await reserveStorage(options.database, {
          organizationId: admin.organizationId!,
          bytes: storageBytes,
          mediaCount: 1,
          idempotencyKey: `${request.id}:${digest}`,
        });
        reservationId = reservation.id;
        const id = randomUUID();
        createdId = id;
        directoryKey = `media/${id}`;
        const originalKey = `${directoryKey}/original${extension}`;
        const [created] = await options.database
          .insert(media)
          .values({
            id,
            organizationId: admin.organizationId!,
            storageKey: originalKey,
            originalName: basename(file.filename),
            mimeType: allowedFiles[extension],
            kind,
            byteSize: storageBytes,
            width: metadata.width,
            height: metadata.height,
            sha256: digest,
          })
          .returning();
        if (!created) throw new Error('Media record was not created');

        await storage.put({
          key: originalKey,
          body: createReadStream(temporaryPath),
          contentLength: uploadedStat.size,
          contentType: allowedFiles[extension],
        });
        if (kind === 'image') {
          await Promise.all(
            (['thumbnail', 'medium'] as const).map(async (variant) => {
              await storage.put({
                key: `${directoryKey}/${variant}.webp`,
                body: createReadStream(
                  join(variantsDirectory, `${variant}.webp`),
                ),
                contentLength: variantSizes![variant],
                contentType: 'image/webp',
              });
            }),
          );
        }
        const [stored] = await options.database
          .update(media)
          .set({
            processingStatus: kind === 'image' ? 'ready' : 'pending',
            processingError: null,
            byteSize: storageBytes,
            perceptualHash,
          })
          .where(eq(media.id, id))
          .returning();
        if (!stored) throw new Error('MEDIA_COMMIT_FAILED');
        const finalized = await finalizeStorageReservation(
          options.database,
          reservation.id,
          storageBytes,
          1,
        );
        if (!finalized) throw new LocalizedAppError('api.media.storageReservationExpired');
        const responseRecord =
          kind === 'video'
            ? await enqueueVideoTranscodeTask({
                database: options.database,
                taskQueue: options.taskQueue,
                organizationId: admin.organizationId!,
                mediaRecord: stored,
                idempotencyKey: `video-transcode:${id}`,
              })
            : stored;
        uploaded.push(dto(responseRecord));
      } catch (error) {
        if (directoryKey) {
          await cleanupStoragePrefix(
            storage,
            directoryKey,
            options.taskQueue,
            admin.organizationId!,
          );
        }
        if (createdId) {
          await options.database
            .delete(media)
            .where(eq(media.id, createdId))
            .catch(() => undefined);
        }
        if (reservationId) {
          await releaseStorageReservation(
            options.database,
            reservationId,
          ).catch(() => undefined);
        }
        sendMediaUploadError(reply, error, request.id);
        return;
      } finally {
        await rm(temporaryDirectory, { recursive: true, force: true });
      }
      }
    } catch (streamError) {
      const code =
        streamError && typeof streamError === 'object' && 'code' in streamError
          ? String((streamError as { code: unknown }).code)
          : '';
      if (code === 'FST_REQ_FILE_TOO_LARGE') {
        sendLocalizedError(reply, {
          status: 413,
          code: 'UPLOAD_REJECTED',
          messageKey: 'api.media.fileSizeLimit',
          params: { maxUploadBytes },
          requestId: request.id,
        });
        return;
      }
      if (code === 'FST_FILES_LIMIT' || code === 'FST_PARTS_LIMIT') {
        sendLocalizedError(reply, {
          status: 400,
          code: 'UPLOAD_REJECTED',
          messageKey: 'api.media.fileCountLimit',
          requestId: request.id,
        });
        return;
      }
      throw streamError;
    }

    if (uploaded.length === 0) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'UPLOAD_REJECTED',
        messageKey: 'api.media.imageRequired',
        requestId: request.id,
      });
      return;
    }
    reply.code(201).send({ data: uploaded });
  });

  // 批量秒传预检：依据文件类型、站点上限与同组织 SHA-256 命中返回去重结果，免除重复字节传输
  app.post('/api/v1/admin/media/preflight', async (request, reply) => {
    if (
      !assertTrustedOrigin(
        request,
        reply,
        appOrigin,
      )
    )
      return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.write',
    );
    if (!admin) return;
    const parsed = mediaPreflightSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.invalidPreflight',
        requestId: request.id,
      });
      return;
    }

    const effectiveLimits = await resolveEffectiveUploadLimits(
      options.database,
      admin.organizationId!,
      {
        maxUploadBytes: options.maxUploadBytes,
      },
    );
    const digests = Array.from(
      new Set(parsed.data.items.map((item) => item.sha256)),
    );
    const existingRows = await options.database
      .select()
      .from(media)
      .where(
        and(
          eq(media.organizationId, admin.organizationId!),
          inArray(media.sha256, digests),
          isNull(media.deletedAt),
        ),
      );
    const existingByDigest = new Map(
      existingRows.map((row) => [row.sha256, row]),
    );

    const results = parsed.data.items.map((item) => {
      const extension = extensionFor(item.originalName);
      if (
        !extension ||
        (item.mimeType &&
          item.mimeType.toLowerCase() !== allowedFiles[extension])
      ) {
        return {
          sha256: item.sha256,
          status: 'rejected' as const,
          reason: 'UNSUPPORTED_TYPE' as const,
        };
      }
      const limit = resolveLimitForMediaExtension(effectiveLimits, extension);
      if (item.byteSize > limit) {
        return {
          sha256: item.sha256,
          status: 'rejected' as const,
          reason: 'FILE_TOO_LARGE' as const,
          limit,
        };
      }
      const existing = existingByDigest.get(item.sha256);
      if (existing?.processingStatus === 'ready') {
        return {
          sha256: item.sha256,
          status: 'instant' as const,
          media: dto(existing),
        };
      }
      if (existing?.processingStatus === 'pending') {
        return {
          sha256: item.sha256,
          status: 'processing' as const,
          media: dto(existing),
        };
      }
      return {
        sha256: item.sha256,
        status: 'upload_required' as const,
      };
    });

    reply.send({ data: { results } });
  });

  app.get('/api/v1/admin/media', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.read',
    );
    if (!admin) return;
    const parsedQuery = mediaListQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.invalidFilter',
        requestId: request.id,
      });
      return;
    }
    let filterIds: string[] | undefined;
    if (parsedQuery.data.ids) {
      const candidates = parsedQuery.data.ids
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      if (
        candidates.length > 50 ||
        candidates.some((item) => !z.uuid().safeParse(item).success)
      ) {
        sendLocalizedError(reply, {
          status: 400,
          code: 'VALIDATION_ERROR',
          messageKey: 'api.media.invalidIdFilter',
          requestId: request.id,
        });
        return;
      }
      filterIds = [...new Set(candidates)];
    }
    const filters = [
      isNull(media.deletedAt),
      eq(media.organizationId, admin.organizationId!),
      filterIds?.length ? inArray(media.id, filterIds) : undefined,
      parsedQuery.data.q
        ? ilike(
            media.originalName,
            `%${parsedQuery.data.q.replace(/[%_\\]/g, '\\$&')}%`,
          )
        : undefined,
      parsedQuery.data.folderId
        ? eq(media.folderId, parsedQuery.data.folderId)
        : undefined,
      parsedQuery.data.publicationStatus
        ? eq(media.publicationStatus, parsedQuery.data.publicationStatus)
        : undefined,
    ];
    const order =
      parsedQuery.data.sort === 'name'
        ? asc(media.originalName)
        : parsedQuery.data.sort === 'newest'
          ? desc(media.createdAt)
          : asc(media.sortOrder);
    const rows = await options.database
      .select()
      .from(media)
      .where(and(...filters))
      .orderBy(order, desc(media.createdAt))
      .limit(100);
    const tagRows = rows.length
      ? await options.database
          .select({
            mediaId: entityTaxonomies.entityId,
            id: taxonomies.id,
            name: taxonomies.name,
          })
          .from(entityTaxonomies)
          .innerJoin(taxonomies, eq(entityTaxonomies.taxonomyId, taxonomies.id))
          .where(
            and(
              eq(entityTaxonomies.entityType, 'media'),
              eq(taxonomies.type, 'media_tag'),
              inArray(
                entityTaxonomies.entityId,
                rows.map((row) => row.id),
              ),
            ),
          )
      : [];
    const tagsByMedia = new Map<string, Array<{ id: string; name: string }>>();
    for (const tag of tagRows) {
      const current = tagsByMedia.get(tag.mediaId) ?? [];
      current.push({ id: tag.id, name: tag.name });
      tagsByMedia.set(tag.mediaId, current);
    }
    reply.send({
      data: rows.map((row) => dto(row, tagsByMedia.get(row.id) ?? [])),
    });
  });

  app.post('/api/v1/admin/media/export', async (request, reply) => {
    if (
      !assertTrustedOrigin(
        request,
        reply,
        appOrigin,
      )
    )
      return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.write',
    );
    if (!admin) return;
    if (
      !enforceRequestRate(request, reply, 'media-export', 5, 60_000, admin.id, {
        keyBy: 'subject',
      })
    )
      return;

    const parsed = mediaExportSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.invalidExportRequest',
        requestId: request.id,
      });
      return;
    }
    const mediaIds = [...new Set(parsed.data.mediaIds)];
    if (mediaIds.length !== parsed.data.mediaIds.length) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.duplicateMediaIds',
        requestId: request.id,
      });
      return;
    }

    const entitlement = await ensureOrganizationEntitlement(
      options.database,
      admin.organizationId!,
    );
    const { maxUploadBytes } =
      await resolveEffectiveUploadLimits(
        options.database,
        admin.organizationId!,
        {
          maxUploadBytes: options.maxUploadBytes,
        },
        entitlement,
      );

    const rows = await options.database
      .select()
      .from(media)
      .where(
        and(
          inArray(media.id, mediaIds),
          eq(media.organizationId, admin.organizationId!),
          eq(media.kind, 'image'),
          eq(media.processingStatus, 'ready'),
          isNull(media.deletedAt),
        ),
      );
    if (rows.length !== mediaIds.length) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.selectedUnavailable',
        requestId: request.id,
      });
      return;
    }
    const totalBytes = rows.reduce((total, row) => total + row.byteSize, 0);
    if (totalBytes > maxUploadBytes * 20) {
      sendLocalizedError(reply, {
        status: 413,
        code: 'MEDIA_EXPORT_LIMIT_EXCEEDED',
        messageKey: 'api.media.exportSizeLimit',
        requestId: request.id,
      });
      return;
    }

    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), 'album-commerce-media-export-'),
    );
    let responseStarted = false;
    try {
      const entries: Array<{ path: string; name: string }> = [];
      for (const record of rows) {
        const sourcePath = join(temporaryDirectory, `${record.id}-source`);
        await pipeline(
          storage.openRead(record.storageKey),
          createWriteStream(sourcePath),
        );
        const sourceBytes = (await stat(sourcePath)).size;
        if (sourceBytes === 0 || sourceBytes > record.byteSize) {
          throw new Error('Stored original exceeds its recorded media size');
        }
        const outputDirectory = join(temporaryDirectory, record.id);
        await mkdir(outputDirectory, { recursive: true });
        const variants = await createImageExportVariants(
          sourcePath,
          outputDirectory,
          parsed.data.watermarkText,
        );
        entries.push(
          { path: variants.sourceSize, name: `${record.id}/source-size.webp` },
          { path: variants.medium, name: `${record.id}/medium.webp` },
          { path: variants.thumbnail, name: `${record.id}/thumbnail.webp` },
        );
      }
      const archivePath = join(temporaryDirectory, 'media-export.zip');
      await createMediaExportArchive(archivePath, entries);
      const archiveStat = await stat(archivePath);
      const archiveStream = createReadStream(archivePath);
      reply.hijack();
      responseStarted = true;
      reply.raw.writeHead(200, {
        'content-type': 'application/zip',
        'content-disposition': 'attachment; filename="media-export.zip"',
        'content-length': archiveStat.size,
      });
      await pipeline(archiveStream, reply.raw);
      await rm(temporaryDirectory, { recursive: true, force: true });
    } catch (error) {
      await rm(temporaryDirectory, { recursive: true, force: true });
      request.log.error(
        { err: error, mediaCount: rows.length },
        'Media export failed',
      );
      if (responseStarted) {
        reply.raw.destroy();
        return;
      }
      sendLocalizedError(reply, {
        status: 500,
        code: 'MEDIA_EXPORT_FAILED',
        messageKey: 'api.media.exportCreateFailed',
        requestId: request.id,
      });
    }
  });

  app.post(
    '/api/v1/admin/media/:id/retry-processing',
    async (request, reply) => {
      if (
        !assertTrustedOrigin(
          request,
          reply,
          appOrigin,
        )
      )
        return;
      const admin = await requirePermission(
        request,
        reply,
        options.database,
        'media.write',
      );
      if (!admin) return;
      if (!options.taskQueue) {
        sendLocalizedError(reply, {
          status: 503,
          code: 'PROCESSING_UNAVAILABLE',
          messageKey: 'api.media.videoQueueUnavailable',
          requestId: request.id,
        });
        return;
      }
      const id = (request.params as { id?: string }).id;
      if (!id || !z.uuid().safeParse(id).success) {
        sendLocalizedError(reply, {
          status: 400,
          code: 'VALIDATION_ERROR',
          messageKey: 'api.media.invalidId',
          requestId: request.id,
        });
        return;
      }
      let [record] = await options.database
        .update(media)
        .set({ processingError: null, processingStatus: 'pending' })
        .where(
          and(
            eq(media.id, id),
            eq(media.organizationId, admin.organizationId!),
            eq(media.kind, 'video'),
            eq(media.processingStatus, 'failed'),
            isNull(media.deletedAt),
          ),
        )
        .returning();
      if (!record) {
        // 若视频因任务异常中断而停留在 pending 且队列已无有效转码任务，允许重入队恢复
        const [pendingRecord] = await options.database
          .select()
          .from(media)
          .where(
            and(
              eq(media.id, id),
              eq(media.organizationId, admin.organizationId!),
              eq(media.kind, 'video'),
              eq(media.processingStatus, 'pending'),
              isNull(media.deletedAt),
            ),
          )
          .limit(1);
        if (!pendingRecord) {
          sendLocalizedError(reply, {
            status: 404,
            code: 'NOT_FOUND',
            messageKey: 'api.media.failedVideoNotFound',
            requestId: request.id,
          });
          return;
        }
        const activeTasks = await options.database
          .select({ id: taskQueueTasks.id })
          .from(taskQueueTasks)
          .where(
            and(
              eq(taskQueueTasks.organizationId, pendingRecord.organizationId),
              eq(taskQueueTasks.kind, 'transcode'),
              sql`${taskQueueTasks.payload}->>'mediaId' = ${pendingRecord.id}`,
              or(
                eq(taskQueueTasks.status, 'running'),
                and(
                  inArray(taskQueueTasks.status, ['queued', 'retry']),
                  lt(taskQueueTasks.attempts, taskQueueTasks.maxAttempts),
                ),
              ),
            ),
          )
          .limit(1);
        if (activeTasks.length > 0) {
          reply.code(202).send({ data: dto(pendingRecord) });
          return;
        }
        record = pendingRecord;
      }
      try {
        await options.taskQueue.enqueue({
          idempotencyKey: `video-transcode-retry:${record.id}:${request.id}`,
          kind: 'transcode',
          organizationId: record.organizationId,
          payload: { mediaId: record.id, task: 'video' },
        });
        reply.code(202).send({ data: dto(record) });
      } catch (error) {
        await options.database
          .update(media)
          .set({
            processingError:
              error instanceof Error
                ? error.message.slice(0, 500)
                : 'Queue unavailable',
            processingStatus: 'failed',
          })
          .where(eq(media.id, record.id));
        sendLocalizedError(reply, {
          status: 503,
          code: 'PROCESSING_UNAVAILABLE',
          messageKey: 'api.media.videoRetryFailed',
          requestId: request.id,
        });
      }
    },
  );

  app.post('/api/v1/admin/media/similar', async (request, reply) => {
    if (
      !assertTrustedOrigin(
        request,
        reply,
        appOrigin,
      )
    )
      return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.read',
    );
    if (!admin) return;
    if (!enforceRequestRate(request, reply, 'media-similar', 30, 60_000))
      return;
    const parsed = mediaSimilaritySchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.invalidSimilarityRequest',
        requestId: request.id,
      });
      return;
    }
    const [source] = await options.database
      .select()
      .from(media)
      .where(
        and(
          eq(media.id, parsed.data.mediaId),
          eq(media.organizationId, admin.organizationId!),
          eq(media.kind, 'image'),
          eq(media.processingStatus, 'ready'),
          isNull(media.deletedAt),
        ),
      )
      .limit(1);
    if (!source) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.sourceImageNotFound',
        requestId: request.id,
      });
      return;
    }
    const sourceHash = isCurrentPerceptualHash(source.perceptualHash)
      ? source.perceptualHash
      : await tryIndexMediaHash(storage, source);
    if (sourceHash !== source.perceptualHash) {
      await options.database
        .update(media)
        .set({ perceptualHash: sourceHash })
        .where(eq(media.id, source.id));
    }
    const ranked: Array<{
      record: typeof media.$inferSelect;
      similarity: number;
      reason: 'perceptual_hash' | 'filename';
    }> = [];
    let cursor: string | undefined;
    while (true) {
      const candidates = await options.database
        .select()
        .from(media)
        .where(
          and(
            eq(media.organizationId, admin.organizationId!),
            eq(media.kind, 'image'),
            eq(media.processingStatus, 'ready'),
            isNull(media.deletedAt),
            sql`${media.id} <> ${source.id}`,
            cursor ? gt(media.id, cursor) : undefined,
          ),
        )
        .orderBy(asc(media.id))
        .limit(100);
      if (candidates.length === 0) break;
      cursor = candidates[candidates.length - 1]!.id;
      for (const candidate of candidates) {
        const candidateHash = isCurrentPerceptualHash(candidate.perceptualHash)
          ? candidate.perceptualHash
          : await tryIndexMediaHash(storage, candidate);
        if (candidateHash !== candidate.perceptualHash) {
          await options.database
            .update(media)
            .set({ perceptualHash: candidateHash })
            .where(eq(media.id, candidate.id));
        }
        const match = mediaSimilarityMatch(
          source.originalName,
          candidate.originalName,
          sourceHash,
          candidateHash,
        );
        if (match) {
          const insertionIndex = ranked.findIndex(
            (item) => item.similarity < match.similarity,
          );
          if (insertionIndex >= 0) {
            ranked.splice(insertionIndex, 0, { record: candidate, ...match });
            if (ranked.length > parsed.data.limit) ranked.pop();
          } else if (ranked.length < parsed.data.limit) {
            ranked.push({ record: candidate, ...match });
          }
        }
      }
    }
    const selected = ranked;
    const productRows = selected.length
      ? await options.database
          .select({
            mediaId: productMedia.mediaId,
            id: products.id,
            name: products.name,
            slug: products.slug,
          })
          .from(productMedia)
          .innerJoin(products, eq(productMedia.productId, products.id))
          .where(
            and(
              inArray(
                productMedia.mediaId,
                selected.map((item) => item.record.id),
              ),
              eq(products.organizationId, admin.organizationId!),
              isNull(products.deletedAt),
            ),
          )
      : [];
    const productsByMedia = new Map<
      string,
      Array<{ id: string; name: string; slug: string }>
    >();
    for (const product of productRows) {
      const current = productsByMedia.get(product.mediaId) ?? [];
      current.push({ id: product.id, name: product.name, slug: product.slug });
      productsByMedia.set(product.mediaId, current);
    }
    await options.database.insert(auditLogs).values({
      organizationId: admin.organizationId,
      adminUserId: admin.id,
      action: 'media.similar_search',
      targetType: 'media',
      targetId: source.id,
      summary: { resultCount: selected.length },
    });
    reply.send({
      data: {
        sourceMediaId: source.id,
        results: selected.map((item) => ({
          media: dto(item.record),
          similarity: Number(item.similarity.toFixed(4)),
          reason: item.reason,
          products: productsByMedia.get(item.record.id) ?? [],
        })),
      },
    });
  });

  app.post('/api/v1/admin/media/similarity/rebuild', async (request, reply) => {
    if (
      !assertTrustedOrigin(
        request,
        reply,
        appOrigin,
      )
    )
      return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.write',
    );
    if (!admin) return;
    if (
      !enforceRequestRate(request, reply, 'media-similarity-rebuild', 3, 60_000)
    )
      return;
    let indexed = 0;
    let failed = 0;
    let cursor: string | undefined;
    while (true) {
      const rows = await options.database
        .select()
        .from(media)
        .where(
          and(
            eq(media.organizationId, admin.organizationId!),
            eq(media.kind, 'image'),
            eq(media.processingStatus, 'ready'),
            isNull(media.deletedAt),
            cursor ? gt(media.id, cursor) : undefined,
          ),
        )
        .orderBy(asc(media.id))
        .limit(500);
      if (rows.length === 0) break;
      cursor = rows[rows.length - 1]!.id;
      for (const row of rows) {
        try {
          const perceptualHash = await indexMediaHash(storage, row);
          await options.database
            .update(media)
            .set({ perceptualHash })
            .where(eq(media.id, row.id));
          indexed += 1;
        } catch {
          await options.database
            .update(media)
            .set({ perceptualHash: null })
            .where(eq(media.id, row.id));
          failed += 1;
        }
      }
    }
    await options.database.insert(auditLogs).values({
      organizationId: admin.organizationId,
      adminUserId: admin.id,
      action: 'media.similarity_rebuild',
      targetType: 'media',
      summary: { indexed, failed },
    });
    reply.send({ data: { indexed, failed } });
  });

  registerMediaTaxonomyRoutes(app, {
    database: options.database,
    appOrigin: appOrigin,
    toDto: (row) => dto(row),
    storage,
    r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
    publicBaseUrl: options.publicBaseUrl,
    cloudflarePurge: options.cloudflarePurge,
  });

  app.get(
    '/api/v1/admin/media/:id/preview/:variant',
    async (request, reply) => {
      const admin = await requirePermission(
        request,
        reply,
        options.database,
        'media.read',
      );
      if (!admin) return;
      const params = request.params as { id?: string; variant?: string };
      const mediaId = parseUuidParam(params.id);
      const variant = params.variant;
      if (
        !mediaId ||
        !variant ||
        !['original', 'thumbnail', 'medium'].includes(variant)
      ) {
        sendLocalizedError(reply, {
          status: 400,
          code: 'VALIDATION_ERROR',
          messageKey: 'api.media.invalidPreviewRequest',
          requestId: request.id,
        });
        return;
      }
      const [record] = await options.database
        .select()
        .from(media)
        .where(
          and(
            eq(media.id, mediaId),
            eq(media.organizationId, admin.organizationId!),
            isNull(media.deletedAt),
            eq(media.processingStatus, 'ready'),
          ),
        )
        .limit(1);
      if (!record) {
        sendLocalizedError(reply, {
          status: 404,
          code: 'NOT_FOUND',
          messageKey: 'api.media.previewNotFound',
          requestId: request.id,
        });
        return;
      }
      const storage: StorageAdapter =
        options.storage ?? new LocalStorageAdapter(options.mediaRoot);
      const prefix = record.storageKey.slice(
        0,
        record.storageKey.lastIndexOf('/'),
      );
      const key =
        record.kind === 'video'
          ? variant === 'thumbnail'
            ? `${prefix}/poster.webp`
            : `${prefix}/video.mp4`
          : variant === 'original'
            ? record.storageKey
            : `${prefix}/${variant}.webp`;
      const contentType =
        record.kind === 'video'
          ? variant === 'thumbnail'
            ? 'image/webp'
            : 'video/mp4'
          : variant === 'original'
            ? record.mimeType
            : 'image/webp';
      if (storage.getSignedUrl) {
        if (!(await storage.exists(key))) {
          sendLocalizedError(reply, {
            status: 404,
            code: 'NOT_FOUND',
            messageKey: 'api.media.previewNotFound',
            requestId: request.id,
          });
          return;
        }
        const signedUrl = await storage.getSignedUrl(key, {
          expiresInSeconds: options.r2PresignedUrlTtlSeconds ?? 120,
          responseContentType: contentType,
          responseCacheControl: 'private, no-store',
        });
        return reply
          .code(302)
          .header('cache-control', 'private, no-store')
          .header('referrer-policy', 'no-referrer')
          .header('x-content-type-options', 'nosniff')
          .redirect(signedUrl);
      }
      const served = await serveStorageObjectWithRange(request, reply, {
        storage,
        key,
        contentType,
        cacheControl: 'private, no-store',
      });
      if (!served) {
        sendLocalizedError(reply, {
          status: 404,
          code: 'NOT_FOUND',
          messageKey: 'api.media.previewNotFound',
          requestId: request.id,
        });
        return;
      }
      return reply;
    },
  );

  registerMediaResumableRoutes(app, {
    database: options.database,
    appOrigin: appOrigin,
    maxUploadBytes: options.maxUploadBytes,
    storage,
    taskQueue: options.taskQueue,
    resumableUploads,
    allowedFiles,
    extensionFor,
    prepareResumableMedia,
    finalizeResumableMedia,
    abortResumableMedia,
    toDto: (row) => dto(row),
  });

  app.delete('/api/v1/admin/media/:id', async (request, reply) => {
    if (
      !assertTrustedOrigin(
        request,
        reply,
        appOrigin,
      )
    )
      return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    const operation = approvalOperationSchema.safeParse(request.body ?? {});
    if (!operation.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.invalidApprovalOp',
        requestId: request.id,
      });
      return;
    }
    if (!id) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.idRequired',
        requestId: request.id,
      });
      return;
    }
    if (
      !(await requireApprovedOperation(
        reply,
        options.database,
        admin,
        'media.delete',
        'media',
        id,
        operation.data.approvalId,
      ))
    )
      return;
    const [record] = await options.database
      .select()
      .from(media)
      .where(
        and(
          eq(media.id, id),
          eq(media.organizationId, admin.organizationId!),
          isNull(media.deletedAt),
        ),
      )
      .limit(1);
    if (!record) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.notFound',
        requestId: request.id,
      });
      return;
    }
    if (record.processingStatus === 'pending') {
      sendLocalizedError(reply, {
        status: 409,
        code: 'MEDIA_UPLOAD_IN_PROGRESS',
        messageKey: 'api.media.uploadInProgress',
        requestId: request.id,
      });
      return;
    }

    const [albumReference, productReference, albumCover, productCover] =
      await Promise.all([
        options.database
          .select({ id: albumItems.id })
          .from(albumItems)
          .innerJoin(albums, eq(albumItems.albumId, albums.id))
          .where(
            and(
              eq(albumItems.mediaId, id),
              eq(albums.organizationId, admin.organizationId!),
            ),
          )
          .limit(1),
        options.database
          .select({ id: productMedia.mediaId })
          .from(productMedia)
          .innerJoin(products, eq(productMedia.productId, products.id))
          .where(
            and(
              eq(productMedia.mediaId, id),
              eq(products.organizationId, admin.organizationId!),
            ),
          )
          .limit(1),
        options.database
          .select({ id: albums.id })
          .from(albums)
          .where(
            and(
              eq(albums.coverMediaId, id),
              eq(albums.organizationId, admin.organizationId!),
            ),
          )
          .limit(1),
        options.database
          .select({ id: products.id })
          .from(products)
          .where(
            and(
              eq(products.coverMediaId, id),
              eq(products.organizationId, admin.organizationId!),
            ),
          )
          .limit(1),
      ]);
    if (
      albumReference.length ||
      productReference.length ||
      albumCover.length ||
      productCover.length
    ) {
      sendLocalizedError(reply, {
        status: 409,
        code: 'CONFLICT',
        messageKey: 'api.media.stillReferenced',
        requestId: request.id,
      });
      return;
    }
    const deletedAt = new Date();
    const entitlement = await ensureOrganizationEntitlement(
      options.database,
      admin.organizationId!,
    );
    const purgeAt = purgeAtFrom(deletedAt, entitlement.recycleRetentionDays);
    const deleted = await options.database.transaction(async (transaction) => {
      const [updated] = await transaction
        .update(media)
        .set({
          deletedAt,
          publicationStatus: 'archived',
          perceptualHash: null,
        })
        .where(
          and(
            eq(media.id, id),
            eq(media.organizationId, admin.organizationId!),
            isNull(media.deletedAt),
          ),
        )
        .returning({ id: media.id });
      if (!updated) return false;
      await createRecycleBinItem(transaction, {
        organizationId: admin.organizationId!,
        resourceType: 'media',
        resourceId: id,
        deletedAt,
        purgeAt,
        deletedBy: admin.id,
        originalState: {
          kind: record.kind,
          status: record.publicationStatus,
          processingStatus: record.processingStatus,
          byteSize: record.byteSize,
          originalName: record.originalName,
          folderId: record.folderId,
          deletedByName: admin.displayName || admin.email,
        },
      });
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'media.delete',
        targetType: 'media',
        targetId: id,
        summary: { purgeAt, recycleBin: true },
      });
      return true;
    });
    if (!deleted) {
      sendLocalizedError(reply, {
        status: 409,
        code: 'CONFLICT',
        messageKey: 'api.media.stateChangedRetryDelete',
        requestId: request.id,
      });
      return;
    }
    try {
      await syncMediaPublicEdgeVisibility({
        database: options.database,
        storage,
        organizationId: admin.organizationId!,
        mediaIds: [id],
        r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
        publicBaseUrl: options.publicBaseUrl,
        cloudflarePurge: options.cloudflarePurge,
      });
    } catch (syncError) {
      request.log.warn(
        { err: syncError, mediaId: id },
        'Failed to sync public R2 prefix after media deletion',
      );
    }
    reply.send({ data: { ok: true, purgeAt } });
  });
}
