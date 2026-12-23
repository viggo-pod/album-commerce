import { and, eq, ilike, inArray, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { generateShortCode, toSafeBase62Slug } from '@album-commerce/contracts';
import * as XLSX from 'xlsx';
import { z } from 'zod';

import {
  auditLogs,
  batchJobs,
  entityTaxonomies,
  productVariants,
  products,
  storeSettings,
  taxonomies,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  LocalizedAppError,
  extractLocalizedErrorMeta,
  resolveRequestLocale,
  sendLocalizedError,
  tApi,
  type ApiLocale,
} from '../i18n/index.js';
import { executeIdempotentMutation } from '../infra/idempotency.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import {
  assertTrustedOrigin,
  requirePermission,
  requireTrustedAppOrigin,
} from './auth.js';
import { allocateUniqueProductSlug } from './products.js';
import { escapeLikePattern, parseUuidParam } from './validation-helpers.js';

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMPORT_EXTENSIONS = new Set(['.xlsx', '.xls', '.csv']);

const importFields = [
  'name',
  'sku',
  'itemNumber',
  'specification',
  'priceAmount',
  'currency',
  'availability',
  'brand',
  'category',
  'tags',
  'minOrderQuantity',
  'mixBatchRule',
] as const;
type ImportField = (typeof importFields)[number];
type ImportRow = Record<string, string>;
type ImportMapping = Partial<Record<ImportField, string>>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const executeSchema = z
  .object({
    importId: z.uuid(),
    mapping: z.record(z.string(), z.string()).optional(),
  })
  .strict();

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).trim();
}

function parseSheet(buffer: Buffer): { columns: string[]; rows: ImportRow[] } {
  const workbook = XLSX.read(buffer, {
    type: 'buffer',
    cellDates: true,
    sheetRows: 5_005,
  });
  if (workbook.SheetNames.length > 20) {
    throw new LocalizedAppError('api.imports.tooManySheets');
  }
  const firstSheet = workbook.SheetNames[0];
  if (!firstSheet) throw new LocalizedAppError('api.imports.noSheets');
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(
    workbook.Sheets[firstSheet]!,
    { header: 1, defval: '' },
  );
  const headerRow = matrix.shift() ?? [];
  const columns = headerRow.slice(0, 50).map(cellText).filter(Boolean);
  if (!columns.length) throw new LocalizedAppError('api.imports.noHeaderRow');
  const rows = matrix
    .map((values) =>
      columns.reduce<ImportRow>((row, column, index) => {
        row[column] = cellText(values[index]);
        return row;
      }, {}),
    )
    .filter((row) => Object.values(row).some(Boolean));
  if (rows.length > 5_000) throw new LocalizedAppError('api.imports.tooManyRows');
  return { columns, rows };
}

function suggestedMapping(columns: string[]): ImportMapping {
  const aliases: Record<ImportField, string[]> = {
    name: ['name', 'product', 'product name', '商品', '商品名称', '名称'],
    sku: ['sku', '款号', '货号', 'product code'],
    itemNumber: ['item number', 'item_number', '货品编号', '货号'],
    specification: ['specification', 'spec', '规格', '参数'],
    priceAmount: ['price', 'price amount', 'price_amount', '价格', '售价'],
    currency: ['currency', '币种', '货币'],
    availability: ['availability', 'stock status', '库存状态', '状态'],
    brand: ['brand', '品牌'],
    category: ['category', '分类', '类目'],
    tags: ['tags', 'tag', '标签'],
    minOrderQuantity: ['minimum order quantity', 'moq', '起批量', '最小起订量'],
    mixBatchRule: ['mix batch rule', '混批规则', '混批'],
  };
  const mapping: ImportMapping = {};
  for (const field of importFields) {
    const match = columns.find((column) =>
      aliases[field].includes(column.trim().toLowerCase()),
    );
    if (match) mapping[field] = match;
  }
  return mapping;
}

function valueFor(row: ImportRow, mapping: ImportMapping, field: ImportField): string {
  const source = mapping[field];
  return source ? row[source]?.trim() ?? '' : '';
}

function parseMoney(value: string): number | null {
  if (!value) return null;
  const amount = Number(value.replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(amount) || amount < 0) return null;
  return Math.round(amount * 100);
}

function parsePositiveInteger(value: string, fallback = 1): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1_000_000) {
    throw new LocalizedAppError('api.imports.invalidMoq');
  }
  return parsed;
}

async function findOrCreateTaxonomy(
  transaction: Transaction,
  organizationId: string,
  type: 'brand' | 'category' | 'tag',
  name: string,
): Promise<string | null> {
  if (!name) return null;
  const [existing] = await transaction
    .select({ id: taxonomies.id })
    .from(taxonomies)
    .where(
      and(
        eq(taxonomies.organizationId, organizationId),
        eq(taxonomies.type, type),
        ilike(taxonomies.name, escapeLikePattern(name)),
      ),
    )
    .limit(1);
  if (existing) return existing.id;
  const [created] = await transaction
    .insert(taxonomies)
    .values({
      organizationId,
      type,
      name,
      slug: `${toSafeBase62Slug(name).slice(0, 4)}${generateShortCode(4)}`,
    })
    .returning({ id: taxonomies.id });
  return created?.id ?? null;
}

async function importRow(
  database: Database,
  organizationId: string,
  row: ImportRow,
  mapping: ImportMapping,
  defaultCurrency = 'AUD',
): Promise<void> {
  const name = valueFor(row, mapping, 'name');
  const sku = valueFor(row, mapping, 'sku');
  if (!name || !sku) throw new LocalizedAppError('api.imports.nameAndSkuRequired');
  const currency = (valueFor(row, mapping, 'currency') || defaultCurrency).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new LocalizedAppError('api.imports.currency3Letter');
  const availability = valueFor(row, mapping, 'availability') || 'available';
  if (!['available', 'limited', 'out_of_stock', 'contact_for_price'].includes(availability)) {
    throw new LocalizedAppError('api.imports.invalidAvailability');
  }
  const brandName = valueFor(row, mapping, 'brand');
  const categoryName = valueFor(row, mapping, 'category');
  const tagNames = valueFor(row, mapping, 'tags')
    .split(/[,，;；]/)
    .map((value) => value.trim())
    .filter(Boolean);
  await database.transaction(async (transaction) => {
    const [existing] = await transaction
      .select({ id: products.id, variantId: productVariants.id })
      .from(products)
      .innerJoin(productVariants, eq(productVariants.productId, products.id))
      .where(
        and(
          eq(products.organizationId, organizationId),
          eq(productVariants.sku, sku),
          isNull(products.deletedAt),
        ),
      )
      .limit(1);
    const brandId = await findOrCreateTaxonomy(transaction, organizationId, 'brand', brandName);
    const categoryId = await findOrCreateTaxonomy(transaction, organizationId, 'category', categoryName);
    const tagIds = (
      await Promise.all(
        tagNames.map((tagName) => findOrCreateTaxonomy(transaction, organizationId, 'tag', tagName)),
      )
    ).filter((id): id is string => Boolean(id));
    const variantFields = {
      itemNumber: valueFor(row, mapping, 'itemNumber') || null,
      specification: valueFor(row, mapping, 'specification') || null,
      priceAmount: parseMoney(valueFor(row, mapping, 'priceAmount')),
      currency,
      availability: availability as 'available' | 'limited' | 'out_of_stock' | 'contact_for_price',
      minOrderQuantity: parsePositiveInteger(valueFor(row, mapping, 'minOrderQuantity')),
      mixBatchRule: valueFor(row, mapping, 'mixBatchRule') || null,
    };
    let productId = existing?.id;
    if (productId) {
      await transaction
        .update(products)
        .set({ name, brandId, updatedAt: new Date() })
        .where(eq(products.id, productId));
      await transaction
        .update(productVariants)
        .set({ ...variantFields, updatedAt: new Date() })
        .where(eq(productVariants.id, existing!.variantId));
    } else {
      const [created] = await transaction
        .insert(products)
        .values({
          organizationId,
          slug: await allocateUniqueProductSlug(transaction, name),
          name,
          brandId,
        })
        .returning({ id: products.id });
      productId = created?.id;
      if (productId) {
        await transaction.insert(productVariants).values({
          productId,
          name: 'Default',
          sku,
          isDefault: true,
          sortOrder: 0,
          ...variantFields,
        });
      }
    }
    if (!productId) throw new LocalizedAppError('api.imports.productNotCreated');
    await transaction
      .delete(entityTaxonomies)
      .where(
        and(
          eq(entityTaxonomies.entityType, 'product'),
          eq(entityTaxonomies.entityId, productId),
          inArray(
            entityTaxonomies.taxonomyId,
            transaction
              .select({ id: taxonomies.id })
              .from(taxonomies)
              .where(inArray(taxonomies.type, ['category', 'tag'])),
          ),
        ),
      );
    const taxonomyIdsToInsert = [
      ...(categoryId ? [categoryId] : []),
      ...tagIds,
    ];
    if (taxonomyIdsToInsert.length) {
      await transaction
        .insert(entityTaxonomies)
        .values(
          taxonomyIdsToInsert.map((taxonomyId) => ({
            entityType: 'product' as const,
            entityId: productId!,
            taxonomyId,
          })),
        )
        .onConflictDoNothing();
    }
  });
}

type CatalogImportPayload = {
  sourceName: string;
  columnMapping: ImportMapping;
  rows: ImportRow[];
  rowCount: number;
};

type CatalogImportResult = {
  successCount: number;
  failedCount: number;
  errors: Array<{ row: number; message: string; messageKey?: string }>;
};

function localizeImportErrors(
  errors: Array<{ row: number; message: string; messageKey?: string }>,
  locale: ApiLocale,
) {
  return errors.map((item) => {
    const localized = extractLocalizedErrorMeta({ messageKey: item.messageKey });
    return {
      row: item.row,
      message: localized.messageKey
        ? tApi(locale, localized.messageKey, localized.messageParams)
        : item.message,
    };
  });
}

function serializeCatalogImportJob(
  row: typeof batchJobs.$inferSelect,
  locale: ApiLocale = 'en-US',
) {
  const payload = (row.payload ?? {}) as Partial<CatalogImportPayload>;
  const result = (row.result ?? {}) as Partial<CatalogImportResult>;
  return {
    id: row.id,
    organizationId: row.organizationId,
    sourceName: payload.sourceName ?? 'import.csv',
    status: row.status,
    idempotencyKey: row.idempotencyKey,
    columnMapping: payload.columnMapping ?? {},
    rows: payload.rows ?? [],
    rowCount: payload.rowCount ?? 0,
    successCount: result.successCount ?? 0,
    failedCount: result.failedCount ?? 0,
    errors: localizeImportErrors(result.errors ?? [], locale),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function processImport(
  database: Database,
  admin: { id: string; organizationId: string },
  importId: string,
  mappingOverride?: ImportMapping,
  locale: ApiLocale = 'en-US',
) {
  const [record] = await database
    .select()
    .from(batchJobs)
    .where(
      and(
        eq(batchJobs.id, importId),
        eq(batchJobs.organizationId, admin.organizationId),
        eq(batchJobs.jobType, 'catalog_import'),
      ),
    )
    .limit(1);
  if (!record) return undefined;
  if (record.status === 'completed') {
    return serializeCatalogImportJob(record, locale);
  }
  const payload = (record.payload ?? {}) as Partial<CatalogImportPayload>;
  const mapping = (mappingOverride ?? payload.columnMapping ?? {}) as ImportMapping;
  const rows = payload.rows ?? [];
  const [currencySetting] = await database
    .select({ value: storeSettings.value })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.organizationId, admin.organizationId),
        eq(storeSettings.key, 'defaultCurrency'),
      ),
    )
    .limit(1);
  const storeDefaultCurrency =
    typeof currencySetting?.value === 'string' && /^[A-Z]{3}$/.test(currencySetting.value)
      ? currencySetting.value
      : 'AUD';
  const errors: Array<{ row: number; message: string; messageKey?: string }> = [];
  let successCount = 0;
  await database
    .update(batchJobs)
    .set({
      status: 'processing',
      payload: {
        ...payload,
        columnMapping: mapping,
      },
      updatedAt: new Date(),
    })
    .where(eq(batchJobs.id, record.id));
  for (const [index, row] of rows.entries()) {
    try {
      await importRow(database, admin.organizationId, row, mapping, storeDefaultCurrency);
      successCount += 1;
    } catch (error) {
      const meta = extractLocalizedErrorMeta(error);
      errors.push({
        row: index + 2,
        message: meta.messageKey
          ? tApi(locale, meta.messageKey, meta.messageParams)
          : error instanceof Error
            ? error.message
            : tApi(locale, 'api.imports.failed'),
        ...(meta.messageKey ? { messageKey: meta.messageKey } : {}),
      });
    }
  }
  const [updated] = await database
    .update(batchJobs)
    .set({
      status: errors.length ? 'failed' : 'completed',
      result: {
        successCount,
        failedCount: errors.length,
        errors,
      },
      updatedAt: new Date(),
    })
    .where(eq(batchJobs.id, record.id))
    .returning();
  await database.insert(auditLogs).values({
    organizationId: admin.organizationId,
    adminUserId: admin.id,
    action: 'catalog.imported',
    targetType: 'catalog_import',
    targetId: record.id,
    summary: { successCount, failedCount: errors.length },
  });
  return updated ? serializeCatalogImportJob(updated, locale) : undefined;
}

export function registerCatalogImportRoutes(
  app: FastifyInstance,
  database: Database,
  appOrigin?: string,
): void {
  const trustedOrigin = requireTrustedAppOrigin(appOrigin);
  app.post('/api/v1/admin/catalog-imports/preview', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(request, reply, database, 'product.write');
    if (!admin) return;
    if (!enforceRequestRate(request, reply, 'catalog-import-preview', 10, 60_000, admin.id, { keyBy: 'subject' })) return;
    try {
      const parts = request.parts({ limits: { files: 1, fileSize: MAX_IMPORT_BYTES } });
      let sourceName = 'catalog.xlsx';
      let fileBuffer: Buffer | undefined;
      for await (const part of parts) {
        if (part.type === 'file') {
          sourceName = part.filename;
          const extension = extname(sourceName).toLowerCase();
          if (!ALLOWED_IMPORT_EXTENSIONS.has(extension)) {
            part.file.resume();
            sendLocalizedError(reply, {
              status: 400,
              code: 'VALIDATION_ERROR',
              messageKey: 'api.imports.allowedFormats',
              requestId: request.id,
            });
            return;
          }
          fileBuffer = await part.toBuffer();
          if (part.file.truncated || fileBuffer.byteLength > MAX_IMPORT_BYTES) {
            sendLocalizedError(reply, {
              status: 413,
              code: 'PAYLOAD_TOO_LARGE',
              messageKey: 'api.imports.fileTooLarge',
              requestId: request.id,
            });
            return;
          }
          break;
        }
      }
      if (!fileBuffer) {
        sendLocalizedError(reply, {
          status: 400,
          code: 'VALIDATION_ERROR',
          messageKey: 'api.imports.fileRequired',
          requestId: request.id,
        });
        return;
      }
      const parsed = parseSheet(fileBuffer);
      const idempotencyKey =
        request.headers['x-idempotency-key']?.toString() ?? randomUUID();
      const [created] = await database
        .insert(batchJobs)
        .values({
          organizationId: admin.organizationId!,
          jobType: 'catalog_import',
          idempotencyKey,
          payload: {
            sourceName,
            columnMapping: suggestedMapping(parsed.columns),
            rows: parsed.rows,
            rowCount: parsed.rows.length,
          },
          result: {
            successCount: 0,
            failedCount: 0,
            errors: [],
          },
        })
        .onConflictDoNothing()
        .returning();
      const record = created ?? (await database
        .select()
        .from(batchJobs)
        .where(
          and(
            eq(batchJobs.organizationId, admin.organizationId!),
            eq(batchJobs.jobType, 'catalog_import'),
            eq(batchJobs.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1))[0];
      reply.code(201).send({
        data: {
          importId: record?.id,
          sourceName,
          columns: parsed.columns,
          rows: parsed.rows.slice(0, 20),
          rowCount: parsed.rows.length,
          suggestedMapping: suggestedMapping(parsed.columns),
        },
      });
    } catch (error) {
      const meta = extractLocalizedErrorMeta(error);
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: meta.messageKey ?? 'api.imports.invalidSpreadsheet',
        params: meta.messageParams,
        requestId: request.id,
      });
    }
  });

  app.post('/api/v1/admin/catalog-imports/execute', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(request, reply, database, 'product.write');
    if (!admin) return;
    if (!enforceRequestRate(request, reply, 'catalog-import-execute', 10, 60_000, admin.id, { keyBy: 'subject' })) return;
    const parsed = executeSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.imports.invalidImport',
        requestId: request.id,
      });
      return;
    }
    const locale = resolveRequestLocale(request);
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `admin.catalog_import.execute:${admin.organizationId}`,
      payload: parsed.data,
      run: async () => {
        const updated = await processImport(
          database,
          { id: admin.id, organizationId: admin.organizationId! },
          parsed.data.importId,
          parsed.data.mapping as ImportMapping | undefined,
          locale,
        );
        if (!updated) {
          sendLocalizedError(reply, {
            status: 404,
            code: 'NOT_FOUND',
            messageKey: 'api.imports.notFound',
            requestId: request.id,
          });
          return null;
        }
        return { statusCode: 200, body: { data: updated } };
      },
    });
  });

  app.post('/api/v1/admin/catalog-imports/:id/retry', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(request, reply, database, 'product.write');
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.imports.invalidId',
        requestId: request.id,
      });
      return;
    }
    const updated = await processImport(
      database,
      { id: admin.id, organizationId: admin.organizationId! },
      id,
      undefined,
      resolveRequestLocale(request),
    );
    if (!updated) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.imports.notFound',
        requestId: request.id,
      });
      return;
    }
    reply.send({ data: updated });
  });

  app.get('/api/v1/admin/catalog-imports/:id/errors', async (request, reply) => {
    const admin = await requirePermission(request, reply, database, 'product.read');
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.imports.invalidId',
        requestId: request.id,
      });
      return;
    }
    const [record] = await database
      .select({ payload: batchJobs.payload, result: batchJobs.result })
      .from(batchJobs)
      .where(
        and(
          eq(batchJobs.id, id),
          eq(batchJobs.organizationId, admin.organizationId!),
          eq(batchJobs.jobType, 'catalog_import'),
        ),
      )
      .limit(1);
    if (!record) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.imports.notFound',
        requestId: request.id,
      });
      return;
    }
    const payload = (record.payload ?? {}) as Partial<CatalogImportPayload>;
    const result = (record.result ?? {}) as Partial<CatalogImportResult>;
    const errors = localizeImportErrors(
      result.errors ?? [],
      resolveRequestLocale(request),
    );
    const sourceName = payload.sourceName ?? 'import.csv';
    const csv = ['row,error', ...errors.map((item) => `${item.row},"${item.message.replaceAll('"', '""')}"`)].join('\n');
    reply
      .type('text/csv')
      .header('content-disposition', `attachment; filename="${sourceName.replace(/[^a-z0-9._-]/gi, '_')}-errors.csv"`)
      .send(csv);
  });
}
