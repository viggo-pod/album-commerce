import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { auditLogs, entityTaxonomies, media, taxonomies } from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { sendLocalizedError } from '../i18n/index.js';
import { executeIdempotentMutation } from '../infra/idempotency.js';
import {
  syncMediaPublicEdgeVisibility,
  type R2PublicEdgeStorageOptions,
} from '../infra/r2-public-media.js';
import { findOrCreateOrganizationTaxonomy } from '../infra/taxonomy.js';
import { assertTrustedOrigin, requirePermission } from './auth.js';

const mediaFolderSchema = z
  .object({ name: z.string().trim().min(1).max(120) })
  .strict();

const mediaTagSchema = z
  .object({ name: z.string().trim().min(1).max(80) })
  .strict();

const mediaBatchPatchSchema = z
  .object({
    mediaIds: z.array(z.uuid()).min(1).max(100),
    copyText: z.string().trim().max(5_000).nullable().optional(),
    folderId: z.uuid().nullable().optional(),
    tagIds: z.array(z.uuid()).max(50).optional(),
    publicationStatus: z.enum(['draft', 'published', 'archived']).optional(),
  })
  .strict();

const mediaOrderSchema = z
  .object({
    items: z
      .array(
        z.object({ id: z.uuid(), sortOrder: z.number().int().nonnegative() }),
      )
      .min(1)
      .max(100),
  })
  .strict();

function buildMediaTaxonomyRows(mediaIds: string[], tagIds: string[]) {
  const rows: Array<{
    entityType: 'media';
    entityId: string;
    taxonomyId: string;
  }> = [];
  for (const mediaId of mediaIds) {
    for (const tagId of tagIds) {
      rows.push({ entityType: 'media', entityId: mediaId, taxonomyId: tagId });
    }
  }
  return rows;
}

export interface MediaTaxonomyRouteDeps extends R2PublicEdgeStorageOptions {
  database: Database;
  appOrigin: string;
  toDto: (row: typeof media.$inferSelect) => unknown;
}

/** 注册素材库目录、标签、批量属性更新与排序路由。 */
export function registerMediaTaxonomyRoutes(
  app: FastifyInstance,
  deps: MediaTaxonomyRouteDeps,
): void {
  const {
    appOrigin,
    database,
    toDto,
    storage,
    r2PublicWorkerOrigin,
    publicBaseUrl,
    cloudflarePurge,
  } = deps;

  app.get('/api/v1/admin/media/folders', async (request, reply) => {
    const admin = await requirePermission(request, reply, database, 'media.read');
    if (!admin) return;
    const rows = await database
      .select()
      .from(taxonomies)
      .where(
        and(
          eq(taxonomies.organizationId, admin.organizationId!),
          eq(taxonomies.type, 'media_folder'),
        ),
      )
      .orderBy(asc(taxonomies.name));
    reply.send({ data: rows });
  });

  app.post('/api/v1/admin/media/folders', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(request, reply, database, 'media.write');
    if (!admin) return;
    const parsed = mediaFolderSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.mediaTaxonomy.invalidFolder',
        requestId: request.id,
      });
      return;
    }
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `admin.media_folder.create:${admin.organizationId}`,
      payload: parsed.data,
      run: async () => {
        const result = await findOrCreateOrganizationTaxonomy({
          database,
          organizationId: admin.organizationId!,
          type: 'media_folder',
          name: parsed.data.name,
          slug: `folder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        });
        return {
          statusCode: result.created ? 201 : 200,
          body: { data: result.record },
        };
      },
    });
  });

  app.get('/api/v1/admin/media/tags', async (request, reply) => {
    const admin = await requirePermission(request, reply, database, 'media.read');
    if (!admin) return;
    const rows = await database
      .select()
      .from(taxonomies)
      .where(
        and(
          eq(taxonomies.organizationId, admin.organizationId!),
          eq(taxonomies.type, 'media_tag'),
        ),
      )
      .orderBy(asc(taxonomies.name));
    reply.send({ data: rows });
  });

  app.post('/api/v1/admin/media/tags', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(request, reply, database, 'media.write');
    if (!admin) return;
    const parsed = mediaTagSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.mediaTaxonomy.invalidTag',
        requestId: request.id,
      });
      return;
    }
    const slug =
      parsed.data.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `mt-${Date.now()}`;
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `admin.media_tag.create:${admin.organizationId}`,
      payload: parsed.data,
      run: async () => {
        const result = await findOrCreateOrganizationTaxonomy({
          database,
          organizationId: admin.organizationId!,
          type: 'media_tag',
          name: parsed.data.name,
          slug,
        });
        return {
          statusCode: result.created ? 201 : 200,
          body: { data: result.record },
        };
      },
    });
  });

  app.patch('/api/v1/admin/media/batch', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(request, reply, database, 'media.write');
    if (!admin) return;
    const parsed = mediaBatchPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.mediaTaxonomy.invalidBatchUpdate',
        requestId: request.id,
      });
      return;
    }
    const ids = [...new Set(parsed.data.mediaIds)];
    const rows = await database
      .select({ id: media.id })
      .from(media)
      .where(
        and(
          eq(media.organizationId, admin.organizationId!),
          inArray(media.id, ids),
          isNull(media.deletedAt),
        ),
      );
    if (rows.length !== ids.length) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.mediaTaxonomy.mediaNotFound',
        requestId: request.id,
      });
      return;
    }
    if (parsed.data.folderId) {
      const [folder] = await database
        .select({ id: taxonomies.id })
        .from(taxonomies)
        .where(
          and(
            eq(taxonomies.id, parsed.data.folderId),
            eq(taxonomies.type, 'media_folder'),
            eq(taxonomies.organizationId, admin.organizationId!),
          ),
        );
      if (!folder) {
        sendLocalizedError(reply, {
          status: 400,
          code: 'VALIDATION_ERROR',
          messageKey: 'api.mediaTaxonomy.folderWrongStore',
          requestId: request.id,
        });
        return;
      }
    }
    if (parsed.data.tagIds) {
      const uniqueTagIds = [...new Set(parsed.data.tagIds)];
      const tagRows = await database
        .select({ id: taxonomies.id })
        .from(taxonomies)
        .where(
          and(
            eq(taxonomies.organizationId, admin.organizationId!),
            eq(taxonomies.type, 'media_tag'),
            inArray(taxonomies.id, uniqueTagIds),
          ),
        );
      if (tagRows.length !== uniqueTagIds.length) {
        sendLocalizedError(reply, {
          status: 400,
          code: 'VALIDATION_ERROR',
          messageKey: 'api.mediaTaxonomy.tagsWrongStore',
          requestId: request.id,
        });
        return;
      }
    }
    const changes: Partial<typeof media.$inferInsert> = {};
    if (Object.hasOwn(parsed.data, 'copyText')) {
      changes.copyText = parsed.data.copyText ?? null;
    }
    if (Object.hasOwn(parsed.data, 'folderId')) {
      changes.folderId = parsed.data.folderId ?? null;
    }
    if (parsed.data.publicationStatus) {
      changes.publicationStatus = parsed.data.publicationStatus;
    }
    const updated = await database.transaction(async (transaction) => {
      if (Object.keys(changes).length) {
        await transaction
          .update(media)
          .set(changes)
          .where(
            and(
              eq(media.organizationId, admin.organizationId!),
              inArray(media.id, ids),
            ),
          );
      }
      if (parsed.data.tagIds) {
        await transaction
          .delete(entityTaxonomies)
          .where(
            and(
              eq(entityTaxonomies.entityType, 'media'),
              inArray(entityTaxonomies.entityId, ids),
            ),
          );
        const tagIds = [...new Set(parsed.data.tagIds)];
        if (tagIds.length) {
          await transaction
            .insert(entityTaxonomies)
            .values(buildMediaTaxonomyRows(ids, tagIds));
        }
      }
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'media.batch_updated',
        targetType: 'media',
        summary: {
          mediaIds: ids,
          changedFields: Object.keys(changes),
          tagsReplaced: parsed.data.tagIds !== undefined,
        },
      });
      return transaction.select().from(media).where(inArray(media.id, ids));
    });
    if (parsed.data.publicationStatus && storage && r2PublicWorkerOrigin) {
      try {
        await syncMediaPublicEdgeVisibility({
          database,
          storage,
          organizationId: admin.organizationId!,
          mediaIds: ids,
          r2PublicWorkerOrigin,
          publicBaseUrl,
          cloudflarePurge,
        });
      } catch (syncError) {
        request.log.warn(
          { err: syncError, mediaIds: ids },
          'Failed to sync public R2 prefix after media batch status update',
        );
      }
    }
    reply.send({ data: updated.map((row) => toDto(row)) });
  });

  app.put('/api/v1/admin/media/order', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(request, reply, database, 'media.write');
    if (!admin) return;
    const parsed = mediaOrderSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.mediaTaxonomy.invalidOrder',
        requestId: request.id,
      });
      return;
    }
    const items = parsed.data.items;
    const uniqueIds = [...new Set(items.map((item) => item.id))];
    if (uniqueIds.length !== items.length) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.mediaTaxonomy.duplicateOrderIds',
        requestId: request.id,
      });
      return;
    }
    const rows = await database
      .select({ id: media.id })
      .from(media)
      .where(
        and(
          eq(media.organizationId, admin.organizationId!),
          inArray(media.id, uniqueIds),
          isNull(media.deletedAt),
        ),
      );
    if (rows.length !== items.length) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.mediaTaxonomy.mediaNotFound',
        requestId: request.id,
      });
      return;
    }
    await database.transaction(async (transaction) => {
      for (const item of items) {
        await transaction
          .update(media)
          .set({ sortOrder: item.sortOrder })
          .where(
            and(
              eq(media.id, item.id),
              eq(media.organizationId, admin.organizationId!),
            ),
          );
      }
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'media.order_updated',
        targetType: 'media',
        summary: { mediaIds: items.map((item) => item.id) },
      });
    });
    reply.send({ data: { ok: true } });
  });
}
