import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { albumItems, albumShareLinks, albums, auditLogs, media, products, taskQueueTasks } from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  collectAlbumMediaIds,
  syncMediaPublicEdgeVisibility,
  type R2PublicEdgeStorageOptions,
} from '../infra/r2-public-media.js';
import type { TaskRecord } from '../infra/task-queue.js';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export function albumNotExpired(now = new Date()) {
  return or(isNull(albums.expiresAt), gt(albums.expiresAt, now));
}

export interface PublicAlbumItemCounts {
  productCount: number;
  mediaCount: number;
}

/** 批量统计公开相册关联的已上架商品数与已发布图片数（与详情页口径一致，零 N+1）。 */
export async function loadBatchPublicAlbumItemCounts(
  database: Database,
  albumIds: string[],
): Promise<Map<string, PublicAlbumItemCounts>> {
  const result = new Map<string, PublicAlbumItemCounts>();
  if (albumIds.length === 0) return result;
  const uniqueIds = Array.from(new Set(albumIds));
  const [productCountRows, mediaCountRows] = await Promise.all([
    database
      .select({
        albumId: albumItems.albumId,
        count: sql<number>`count(*)`,
      })
      .from(albumItems)
      .innerJoin(products, eq(albumItems.productId, products.id))
      .where(
        and(
          inArray(albumItems.albumId, uniqueIds),
          eq(albumItems.itemType, 'product'),
          eq(products.status, 'published'),
          isNull(products.deletedAt),
        ),
      )
      .groupBy(albumItems.albumId),
    database
      .select({
        albumId: albumItems.albumId,
        count: sql<number>`count(*)`,
      })
      .from(albumItems)
      .innerJoin(media, eq(albumItems.mediaId, media.id))
      .where(
        and(
          inArray(albumItems.albumId, uniqueIds),
          eq(albumItems.itemType, 'media'),
          eq(media.kind, 'image'),
          eq(media.processingStatus, 'ready'),
          eq(media.publicationStatus, 'published'),
          isNull(media.deletedAt),
        ),
      )
      .groupBy(albumItems.albumId),
  ]);
  for (const id of uniqueIds) {
    result.set(id, { productCount: 0, mediaCount: 0 });
  }
  for (const row of productCountRows) {
    const entry = result.get(row.albumId) ?? { productCount: 0, mediaCount: 0 };
    entry.productCount = Number(row.count);
    result.set(row.albumId, entry);
  }
  for (const row of mediaCountRows) {
    const entry = result.get(row.albumId) ?? { productCount: 0, mediaCount: 0 };
    entry.mediaCount = Number(row.count);
    result.set(row.albumId, entry);
  }
  return result;
}

/** 在当前事务内吊销指定相册尚未作废的私密分享链接及会话并写入审计日志。 */
export async function revokeAlbumShareLinks(
  transaction: Transaction,
  organizationId: string,
  adminUserId: string | null,
  albumId: string,
  reason: string,
): Promise<void> {
  const now = new Date();
  const revoked = await transaction
    .update(albumShareLinks)
    .set({ revokedAt: now })
    .where(
      and(
        eq(albumShareLinks.organizationId, organizationId),
        eq(albumShareLinks.albumId, albumId),
        isNull(albumShareLinks.revokedAt),
      ),
    )
    .returning({ id: albumShareLinks.id });
  if (revoked.length === 0) return;
  await transaction.insert(auditLogs).values({
    organizationId,
    adminUserId,
    action: 'album_share.revoke_all',
    targetType: 'album',
    targetId: albumId,
    summary: { count: revoked.length, reason },
    createdAt: now,
  });
}

export async function scheduleAlbumExpiration(
  transaction: Transaction,
  input: {
    albumId: string;
    expiresAt: Date | null;
    organizationId: string;
  },
): Promise<void> {
  await transaction
    .update(taskQueueTasks)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(
      and(
        eq(taskQueueTasks.organizationId, input.organizationId),
        eq(taskQueueTasks.kind, 'report'),
        inArray(taskQueueTasks.status, ['queued', 'retry']),
        sql`${taskQueueTasks.payload}->>'task' = 'album-expiration'`,
        sql`${taskQueueTasks.payload}->>'albumId' = ${input.albumId}`,
      ),
    );

  if (!input.expiresAt) return;
  const [active] = await transaction
    .select({ id: taskQueueTasks.id })
    .from(taskQueueTasks)
    .where(
      and(
        eq(taskQueueTasks.organizationId, input.organizationId),
        eq(taskQueueTasks.kind, 'report'),
        inArray(taskQueueTasks.status, ['queued', 'retry']),
        sql`${taskQueueTasks.payload}->>'task' = 'album-expiration'`,
        sql`${taskQueueTasks.payload}->>'albumId' = ${input.albumId}`,
        sql`${taskQueueTasks.payload}->>'expiresAt' = ${input.expiresAt.toISOString()}`,
      ),
    )
    .limit(1);
  if (active) return;

  await transaction.insert(taskQueueTasks).values({
    organizationId: input.organizationId,
    kind: 'report',
    payload: {
      task: 'album-expiration',
      albumId: input.albumId,
      expiresAt: input.expiresAt.toISOString(),
    },
    idempotencyKey: `album-expiration:${input.albumId}:${input.expiresAt.toISOString()}:${randomUUID()}`,
    availableAt: input.expiresAt,
    maxAttempts: 5,
  });
}

export async function runAlbumExpirationTask(
  input: R2PublicEdgeStorageOptions & {
    assertLease: () => Promise<void>;
    database: Database;
    task: TaskRecord;
  },
): Promise<void> {
  const albumId = input.task.payload.albumId;
  const expiresAtValue = input.task.payload.expiresAt;
  if (typeof albumId !== 'string' || typeof expiresAtValue !== 'string') {
    throw new Error('Album expiration task payload is invalid');
  }
  const expectedExpiry = new Date(expiresAtValue);
  if (!Number.isFinite(expectedExpiry.getTime())) {
    throw new Error('Album expiration task expiry is invalid');
  }

  await input.assertLease();
  const expiredAlbum = await input.database.transaction(async (transaction) => {
    const [album] = await transaction
      .select()
      .from(albums)
      .where(eq(albums.id, albumId))
      .for('update');
    if (
      !album ||
      album.status !== 'published' ||
      album.deletedAt ||
      !album.expiresAt ||
      album.expiresAt.getTime() !== expectedExpiry.getTime() ||
      album.expiresAt.getTime() > Date.now()
    ) {
      return null;
    }

    const now = new Date();
    const [archived] = await transaction
      .update(albums)
      .set({ status: 'archived', updatedAt: now })
      .where(
        and(
          eq(albums.id, albumId),
          eq(albums.status, 'published'),
          eq(albums.expiresAt, expectedExpiry),
          isNull(albums.deletedAt),
        ),
      )
      .returning({ id: albums.id });
    if (!archived) return null;
    await transaction.insert(auditLogs).values({
      organizationId: album.organizationId,
      adminUserId: null,
      action: 'album.expire',
      targetType: 'album',
      targetId: album.id,
      summary: { expiresAt: expectedExpiry.toISOString(), source: 'task' },
      createdAt: now,
    });
    await revokeAlbumShareLinks(
      transaction,
      album.organizationId,
      null,
      album.id,
      'album_expired',
    );
    return { organizationId: album.organizationId, albumId: album.id };
  });

  if (expiredAlbum && input.storage && input.r2PublicWorkerOrigin) {
    const mediaIds = await collectAlbumMediaIds(
      input.database,
      expiredAlbum.organizationId,
      expiredAlbum.albumId,
    );
    await syncMediaPublicEdgeVisibility({
      database: input.database,
      storage: input.storage,
      organizationId: expiredAlbum.organizationId,
      mediaIds,
      r2PublicWorkerOrigin: input.r2PublicWorkerOrigin,
      publicBaseUrl: input.publicBaseUrl,
      cloudflarePurge: input.cloudflarePurge,
    });
  }
}
