import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import {
  albums,
  auditLogs,
  leadStatusEnum,
  leads,
  products,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { sendLocalizedError } from '../i18n/index.js';
import { executeIdempotentMutation } from '../infra/idempotency.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import type { TaskQueue } from '../infra/task-queue.js';
import {
  assertTrustedOrigin,
  requirePermission,
  requireTrustedAppOrigin,
} from './auth.js';
import {
  publicTargetOrganizationId,
  targetSchema,
} from './engagement.js';
import { enqueueFeishuAlert } from './feishu-webhook.js';
import { parseUuidParam } from './validation-helpers.js';
import { listSocialVisitorProfiles } from './social.js';
import { createRecycleBinItem, purgeAtFrom } from './storage-lifecycle.js';

const leadInputSchema = z
  .object({
    targetType: targetSchema,
    targetId: z.uuid(),
    name: z
      .string()
      .trim()
      .max(120)
      .optional()
      .transform((value) => value || null),
    contact: z.string().trim().min(3).max(200),
    message: z
      .string()
      .trim()
      .max(2_000)
      .optional()
      .transform((value) => value || null),
    consent: z.literal(true),
  })
  .strict();

const leadPatchSchema = z
  .object({
    status: z.enum(leadStatusEnum.enumValues).optional(),
    note: z.union([z.string().trim().max(4_000), z.null()]).optional(),
  })
  .strict()
  .refine((value) => value.status !== undefined || value.note !== undefined);

async function requireLeadAdministrator(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database,
  permission: 'customer.read' | 'customer.write',
) {
  const admin = await requirePermission(request, reply, database, permission);
  if (!admin) return null;
  if (admin.role !== 'owner' && admin.role !== 'admin') {
    sendLocalizedError(reply, {
      status: 403,
      code: 'FORBIDDEN',
      messageKey: 'api.leads.adminRequired',
      requestId: request.id,
    });
    return null;
  }
  return admin;
}

export function registerLeadRoutes(
  app: FastifyInstance,
  database: Database,
  appOrigin?: string,
  deliveryOptions?: { taskQueue?: TaskQueue },
): void {
  const trustedOrigin = requireTrustedAppOrigin(appOrigin);
  app.post('/api/v1/public/leads', async (request, reply) => {
    if (!enforceRequestRate(request, reply, 'lead', 5, 60_000)) return;
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const parsed = leadInputSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.leads.invalidInquiry',
        requestId: request.id,
      });
      return;
    }
    const organizationId = await publicTargetOrganizationId(
      database,
      parsed.data.targetType,
      parsed.data.targetId,
      request,
    );
    if (!organizationId) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.leads.targetNotFound',
        requestId: request.id,
      });
      return;
    }
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `public.lead:${organizationId}`,
      payload: parsed.data,
      ttlMs: 10 * 60_000,
      run: async () => {
        const [created] = await database
          .insert(leads)
          .values({
            organizationId,
            targetType: parsed.data.targetType,
            targetId: parsed.data.targetId,
            name: parsed.data.name,
            contact: parsed.data.contact,
            message: parsed.data.message,
            consentAt: new Date(),
          })
          .returning({ id: leads.id, createdAt: leads.createdAt });
        if (created) {
          await enqueueFeishuAlert(deliveryOptions?.taskQueue, organizationId, {
            eventType: 'lead.created',
            entityId: created.id,
            text: `[New Inquiry] #${created.id.slice(0, 8)} (${parsed.data.targetType})`,
          }).catch(() => undefined);
        }
        return { statusCode: 201, body: { data: created } };
      },
    });
  });

  app.get('/api/v1/admin/leads', async (request, reply) => {
    const admin = await requireLeadAdministrator(
      request,
      reply,
      database,
      'customer.read',
    );
    if (!admin) return;
    const querySchema = z
      .object({
        status: z.enum(leadStatusEnum.enumValues).optional(),
      })
      .strict();
    const query = querySchema.safeParse(request.query);
    if (!query.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.leads.invalidFilter',
        requestId: request.id,
      });
      return;
    }
    const filters = [
      eq(leads.organizationId, admin.organizationId!),
      isNull(leads.deletedAt),
    ];
    if (query.data.status) filters.push(eq(leads.status, query.data.status));
    const rows = await database
      .select({
        id: leads.id,
        organizationId: leads.organizationId,
        targetType: leads.targetType,
        targetId: leads.targetId,
        name: leads.name,
        contact: leads.contact,
        message: leads.message,
        status: leads.status,
        note: leads.note,
        consentAt: leads.consentAt,
        createdAt: leads.createdAt,
        updatedAt: leads.updatedAt,
        targetTitle: sql<string | null>`CASE WHEN ${leads.targetType} = 'album' THEN ${albums.title} WHEN ${leads.targetType} = 'product' THEN ${products.name} ELSE NULL END`,
        targetSlug: sql<string | null>`CASE WHEN ${leads.targetType} = 'album' THEN ${albums.slug} WHEN ${leads.targetType} = 'product' THEN ${products.slug} ELSE NULL END`,
      })
      .from(leads)
      .leftJoin(
        albums,
        and(eq(leads.targetType, 'album'), eq(leads.targetId, albums.id)),
      )
      .leftJoin(
        products,
        and(eq(leads.targetType, 'product'), eq(leads.targetId, products.id)),
      )
      .where(and(...filters))
      .orderBy(desc(leads.createdAt), desc(leads.id))
      .limit(500);
    reply.send({ data: rows });
  });

  app.get('/api/v1/admin/visitors', async (request, reply) => {
    const admin = await requireLeadAdministrator(
      request,
      reply,
      database,
      'customer.read',
    );
    if (!admin) return;
    reply.send({ data: { items: await listSocialVisitorProfiles(database) } });
  });

  app.patch('/api/v1/admin/leads/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requireLeadAdministrator(
      request,
      reply,
      database,
      'customer.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.leads.notFound',
        requestId: request.id,
      });
      return;
    }
    const parsed = leadPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.leads.invalidUpdate',
        requestId: request.id,
      });
      return;
    }
    const updated = await database.transaction(async (transaction) => {
      const [row] = await transaction
        .update(leads)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(
          and(
            eq(leads.id, id),
            eq(leads.organizationId, admin.organizationId!),
            isNull(leads.deletedAt),
          ),
        )
        .returning();
      if (!row) return null;
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'lead.update',
        targetType: 'lead',
        targetId: row.id,
        summary: {
          ...(parsed.data.status ? { status: parsed.data.status } : {}),
          ...(parsed.data.note !== undefined ? { noteChanged: true } : {}),
        },
      });
      return row;
    });
    if (!updated) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.leads.notFound',
        requestId: request.id,
      });
      return;
    }
    reply.send({ data: updated });
  });

  app.delete('/api/v1/admin/leads/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requireLeadAdministrator(
      request,
      reply,
      database,
      'customer.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.leads.notFound',
        requestId: request.id,
      });
      return;
    }
    const deleted = await database.transaction(async (transaction) => {
      const now = new Date();
      const purgeAt = purgeAtFrom(now);
      const [row] = await transaction
        .update(leads)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(leads.id, id),
            eq(leads.organizationId, admin.organizationId!),
            isNull(leads.deletedAt),
          ),
        )
        .returning();
      if (!row) return false;
      await createRecycleBinItem(transaction, {
        organizationId: admin.organizationId!,
        resourceType: 'lead',
        resourceId: row.id,
        deletedAt: now,
        purgeAt,
        deletedBy: admin.id,
        originalState: {
          status: row.status,
          targetType: row.targetType,
          targetId: row.targetId,
          name: row.name,
          contact: row.contact,
          message: row.message,
          deletedByName: admin.email,
        },
      });
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'lead.trash',
        targetType: 'lead',
        targetId: row.id,
        summary: { purgeAt },
      });
      return true;
    });
    if (!deleted) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.leads.notFound',
        requestId: request.id,
      });
      return;
    }
    reply.send({ data: { ok: true } });
  });
}
