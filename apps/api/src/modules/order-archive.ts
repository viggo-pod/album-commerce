import { randomUUID } from 'node:crypto';
import { chmod, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { eq } from 'drizzle-orm';

import { orderItems, orders } from '../db/schema.js';
import type { Database } from '../infra/database.js';
import type { TaskQueue } from '../infra/task-queue.js';
import { enqueueOrderGdriveArchive } from './order-gdrive.js';

const ARCHIVE_ORDER_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OrderArchiveSnapshot {
  schemaVersion: 1;
  orderId: string;
  organizationId: string;
  status: string;
  paymentStatus: string;
  paymentMethod: string | null;
  currency: string;
  subtotalAmount: number;
  discountAmount: number;
  couponCode: string | null;
  totalAmount: number;
  name: string | null;
  contact: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string;
  items: Array<{
    id: string;
    productId: string | null;
    variantId: string | null;
    productName: string;
    variantName: string | null;
    itemSpecification: string | null;
    quantity: number;
    unitPriceAmount: number;
    lineTotalAmount: number;
    currency: string;
  }>;
}

/** 根据订单号构建不可变订单归档快照（含明细与当前状态）。 */
export async function buildOrderArchiveSnapshot(
  database: Database,
  orderId: string,
): Promise<OrderArchiveSnapshot | null> {
  if (!ARCHIVE_ORDER_UUID_RE.test(orderId)) return null;
  const [order] = await database
    .select()
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);
  if (!order) return null;
  const items = await database
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id));
  return {
    schemaVersion: 1,
    orderId: order.id,
    organizationId: order.organizationId,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod ?? null,
    currency: order.currency,
    subtotalAmount: order.subtotalAmount,
    discountAmount: order.discountAmount,
    couponCode: order.couponCode ?? null,
    totalAmount: order.totalAmount,
    name: order.name ?? null,
    contact: order.contact,
    createdAt: new Date(String(order.createdAt)).toISOString(),
    updatedAt: new Date(String(order.updatedAt)).toISOString(),
    archivedAt: new Date().toISOString(),
    items: items.map((item) => ({
      id: item.id,
      productId: item.productId ?? null,
      variantId: item.variantId ?? null,
      productName: item.productName,
      variantName: item.variantName ?? null,
      itemSpecification: item.itemSpecification ?? null,
      quantity: item.quantity,
      unitPriceAmount: item.unitPriceAmount,
      lineTotalAmount: item.lineTotalAmount,
      currency: item.currency,
    })),
  };
}

/** 将订单快照原子落盘到 Linux 非公网目录 YYYY-MM/<orderId>.json（0700/0600，先写临时文件再 rename）。 */
export async function writeLocalOrderArchive(
  archiveDir: string,
  snapshot: OrderArchiveSnapshot,
): Promise<string> {
  if (!ARCHIVE_ORDER_UUID_RE.test(snapshot.orderId)) {
    throw new Error('Invalid order ID for local archive');
  }
  const monthKey = snapshot.createdAt.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(monthKey)) {
    throw new Error('Invalid createdAt month for local archive');
  }
  const rootDir = path.resolve(archiveDir);
  const monthDir = path.join(rootDir, monthKey);
  await mkdir(rootDir, { recursive: true, mode: 0o700 });
  await chmod(rootDir, 0o700).catch(() => undefined);
  await mkdir(monthDir, { recursive: true, mode: 0o700 });
  await chmod(monthDir, 0o700).catch(() => undefined);

  const finalPath = path.join(monthDir, `${snapshot.orderId}.json`);
  const tmpPath = path.join(
    monthDir,
    `.${snapshot.orderId}.${randomUUID()}.tmp`,
  );
  const payload = `${JSON.stringify(snapshot, null, 2)}\n`;
  try {
    await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    await chmod(tmpPath, 0o600).catch(() => undefined);
    await rename(tmpPath, finalPath);
    await chmod(finalPath, 0o600).catch(() => undefined);
    return finalPath;
  } catch (error) {
    await unlink(tmpPath).catch(() => undefined);
    throw error;
  }
}

/** 同步将订单最新快照写入 Linux 本地归档目录；未配置目录或单次 IO 异常不阻塞业务主流程。 */
export async function syncOrderToLocalArchive(
  database: Database,
  orderId: string,
  archiveDir?: string,
  logger?: { warn: (obj: Record<string, unknown>, msg: string) => void },
): Promise<string | null> {
  const cleanDir = archiveDir?.trim();
  if (!cleanDir) return null;
  try {
    const snapshot = await buildOrderArchiveSnapshot(database, orderId);
    if (!snapshot) return null;
    return await writeLocalOrderArchive(cleanDir, snapshot);
  } catch (error) {
    logger?.warn(
      {
        orderId,
        errName: error instanceof Error ? error.name : 'Error',
        errMessage: error instanceof Error ? error.message : 'unknown',
      },
      'Local order archive write failed',
    );
    return null;
  }
}

/** 统一执行订单本地灾备归档 + 异步 Google 云盘归档入队，避免订单与支付模块重复编排。 */
export async function syncOrderRetentionChannels(options: {
  database: Database;
  taskQueue?: TaskQueue;
  organizationId: string;
  orderId: string;
  versionTag: string;
  orderArchiveDir?: string;
  logger?: { warn: (obj: Record<string, unknown>, msg: string) => void };
}): Promise<void> {
  await syncOrderToLocalArchive(
    options.database,
    options.orderId,
    options.orderArchiveDir,
    options.logger,
  );
  await enqueueOrderGdriveArchive(
    options.taskQueue,
    options.organizationId,
    options.orderId,
    options.versionTag,
  ).catch(() => undefined);
}
