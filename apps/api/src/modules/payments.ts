import { createHmac, timingSafeEqual } from 'node:crypto';

import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import {
  auditLogs,
  orderItems,
  orders,
  stripeWebhookEvents,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { sendLocalizedError, type ApiMessageKey } from '../i18n/index.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import type { TaskQueue } from '../infra/task-queue.js';
import { assertTrustedOrigin, requireStoreAdmin } from './auth.js';
import { enqueueFeishuAlert } from './feishu-webhook.js';
import { syncOrderRetentionChannels } from './order-archive.js';
import { isFeatureEnabled } from './settings.js';
import { parseUuidParam } from './validation-helpers.js';

declare module 'fastify' {
  interface FastifyRequest {
    stripeRawBody: Buffer | null;
  }
}

export const STRIPE_CHECKOUT_SESSIONS_URL =
  'https://api.stripe.com/v1/checkout/sessions';
export const STRIPE_CHECKOUT_HOST = 'checkout.stripe.com';

const checkoutSessionSchema = z.object({
  id: z.string().min(1),
  url: z.url({ protocol: /^https$/ }),
  expires_at: z.number().int().positive(),
});

const stripeEventEnvelopeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  data: z.object({ object: z.unknown() }),
});

const stripeCheckoutSessionSchema = z.object({
  id: z.string().min(1),
  amount_total: z.number().int().nonnegative(),
  currency: z.string().length(3),
  metadata: z.object({ order_id: z.uuid() }).passthrough(),
  payment_status: z.enum(['paid', 'unpaid']).optional(),
});

type StripeEvent = {
  id: string;
  type: string;
  data: { object: z.infer<typeof stripeCheckoutSessionSchema> };
};

function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  messageKey: ApiMessageKey,
  requestId: string,
): void {
  sendLocalizedError(reply, { status, code, messageKey, requestId });
}

export function verifyStripeSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!signatureHeader) return false;
  const values = signatureHeader.split(',').map((part) => part.split('='));
  const timestamp = values.find(([key]) => key === 't')?.[1];
  if (!timestamp || !/^\d+$/.test(timestamp)) return false;
  const timestampNumber = Number(timestamp);
  if (Math.abs(nowSeconds - timestampNumber) > 300) return false;
  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest();
  return values.some(([key, value]) => {
    if (key !== 'v1' || !value || !/^[0-9a-f]{64}$/i.test(value)) return false;
    const candidate = Buffer.from(value, 'hex');
    return (
      candidate.length === expected.length &&
      timingSafeEqual(candidate, expected)
    );
  });
}

export async function createStripeCheckoutSession(input: {
  apiKey: string;
  amount: number;
  currency: string;
  discountAmount?: number;
  idempotencyKey: string;
  items: Array<{
    name: string;
    quantity: number;
    unitAmount: number;
  }>;
  orderId: string;
  origin: string;
  fetcher?: typeof fetch;
}): Promise<z.infer<typeof checkoutSessionSchema>> {
  const itemTotal = input.items.reduce(
    (total, item) => total + item.unitAmount * item.quantity,
    0,
  );
  const discountAmount = input.discountAmount ?? 0;
  if (
    !Number.isSafeInteger(input.amount) ||
    !Number.isSafeInteger(discountAmount) ||
    discountAmount < 0 ||
    itemTotal - discountAmount !== input.amount
  )
    throw new Error('Checkout line items do not match the order snapshot');
  const checkoutItems =
    discountAmount > 0
      ? [
          {
            name: 'Order total after coupon',
            quantity: 1,
            unitAmount: input.amount,
          },
        ]
      : input.items;
  const body = new URLSearchParams({
    mode: 'payment',
    client_reference_id: input.orderId,
    success_url: `${input.origin}/orders/${input.orderId}?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${input.origin}/orders/${input.orderId}?cancelled=1`,
    'metadata[order_id]': input.orderId,
    'payment_intent_data[metadata][order_id]': input.orderId,
    'line_items[0][price_data][currency]': input.currency.toLowerCase(),
  });
  checkoutItems.forEach((item, index) => {
    body.set(
      `line_items[${index}][price_data][currency]`,
      input.currency.toLowerCase(),
    );
    body.set(
      `line_items[${index}][price_data][unit_amount]`,
      String(item.unitAmount),
    );
    body.set(`line_items[${index}][price_data][product_data][name]`, item.name);
    body.set(`line_items[${index}][quantity]`, String(item.quantity));
  });
  const response = await (input.fetcher ?? fetch)(
    STRIPE_CHECKOUT_SESSIONS_URL,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${input.apiKey}`,
        'content-type': 'application/x-www-form-urlencoded',
        'idempotency-key': input.idempotencyKey,
      },
      body,
    },
  );
  const responseBody: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error('Stripe Checkout request failed');
  const parsed = checkoutSessionSchema.safeParse(responseBody);
  if (
    !parsed.success ||
    new URL(parsed.data.url).hostname !== STRIPE_CHECKOUT_HOST
  )
    throw new Error('Stripe returned an invalid Checkout session');
  return parsed.data;
}

function requireOrderAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database,
) {
  return requireStoreAdmin(
    request,
    reply,
    database,
    'customer.write',
    'api.payments.cashAdminRequired',
  );
}

export function registerOrderPaymentRoutes(
  app: FastifyInstance,
  options: {
    appOrigin: string;
    database: Database;
    stripeSecretKey?: string;
    stripeWebhookSecret?: string;
    taskQueue?: TaskQueue;
    orderArchiveDir?: string;
  },
): void {
  const {
    appOrigin,
    database,
    stripeSecretKey,
    stripeWebhookSecret,
    taskQueue,
    orderArchiveDir,
  } = options;

  app.post('/api/v1/public/orders/:id/checkout', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    if (!enforceRequestRate(request, reply, 'order-checkout', 5, 60_000))
      return;
    if (!stripeSecretKey || !stripeWebhookSecret) {
      sendError(
        reply,
        503,
        'INTERNAL_ERROR',
        'api.payments.unavailable',
        request.id,
      );
      return;
    }
    const id = (request.params as { id?: string }).id ?? '';
    if (!z.uuid().safeParse(id).success) {
      sendError(reply, 404, 'NOT_FOUND', 'api.orders.notFound', request.id);
      return;
    }

    try {
      const result = await database.transaction(async (transaction) => {
        const [order] = await transaction
          .select()
          .from(orders)
          .where(eq(orders.id, id))
          .for('update')
          .limit(1);
        if (!order) return { kind: 'missing' as const };
        if (!(await isFeatureEnabled(database, order.organizationId, 'stripePayment'))) {
          return { kind: 'disabled' as const };
        }
        if (order.status === 'cancelled') return { kind: 'closed' as const };
        if (order.paymentStatus === 'paid') return { kind: 'paid' as const };
        if (
          order.paymentStatus === 'pending' &&
          order.stripeSessionUrl &&
          order.stripeSessionExpiresAt &&
          order.stripeSessionExpiresAt > new Date()
        ) {
          return {
            kind: 'ready' as const,
            url: order.stripeSessionUrl,
            expiresAt: order.stripeSessionExpiresAt,
          };
        }
        if (order.paymentStatus === 'pending')
          return { kind: 'pending' as const };
        const items = await transaction
          .select()
          .from(orderItems)
          .where(eq(orderItems.orderId, order.id));
        const attempt = order.paymentAttempt + 1;
        const session = await createStripeCheckoutSession({
          apiKey: stripeSecretKey,
          amount: order.totalAmount,
          currency: order.currency,
          discountAmount: order.discountAmount,
          idempotencyKey: `order-${order.id}-${attempt}`,
          items: items.map((item) => ({
            name: [item.productName, item.variantName]
              .filter(Boolean)
              .join(' / '),
            quantity: item.quantity,
            unitAmount: item.unitPriceAmount,
          })),
          orderId: order.id,
          origin: appOrigin,
        });
        const expiresAt = new Date(session.expires_at * 1000);
        await transaction
          .update(orders)
          .set({
            paymentAttempt: attempt,
            paymentMethod: 'stripe',
            paymentStatus: 'pending',
            stripeSessionExpiresAt: expiresAt,
            stripeSessionId: session.id,
            stripeSessionUrl: session.url,
            updatedAt: new Date(),
          })
          .where(eq(orders.id, order.id));
        return { kind: 'ready' as const, url: session.url, expiresAt };
      });
      if (result.kind === 'missing') {
        sendError(reply, 404, 'NOT_FOUND', 'api.orders.notFound', request.id);
        return;
      }
      if (result.kind === 'disabled') {
        sendError(reply, 403, 'FORBIDDEN', 'api.payments.disabled', request.id);
        return;
      }
      if (result.kind === 'closed' || result.kind === 'paid') {
        sendError(
          reply,
          409,
          'CONFLICT',
          'api.payments.cannotAcceptPayment',
          request.id,
        );
        return;
      }
      if (result.kind === 'pending') {
        sendError(
          reply,
          409,
          'CONFLICT',
          'api.payments.confirmationPending',
          request.id,
        );
        return;
      }
      reply.send({ data: { url: result.url, expiresAt: result.expiresAt } });
    } catch {
      sendError(
        reply,
        502,
        'INTERNAL_ERROR',
        'api.payments.sessionCreateFailed',
        request.id,
      );
    }
  });

  app.post('/api/v1/admin/orders/:id/cash-payment', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requireOrderAdmin(request, reply, database);
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.orders.notFound', request.id);
      return;
    }
    const result = await database.transaction(async (transaction) => {
      const [order] = await transaction
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.id, id),
            eq(orders.organizationId, admin.organizationId!),
          ),
        )
        .for('update')
        .limit(1);
      if (!order) return { kind: 'missing' as const };
      if (order.status === 'cancelled' || order.paymentStatus === 'paid')
        return { kind: 'closed' as const };
      if (order.paymentStatus === 'pending')
        return { kind: 'pending' as const };
      const [updated] = await transaction
        .update(orders)
        .set({
          paymentMethod: 'cash',
          paymentStatus: 'paid',
          updatedAt: new Date(),
        })
        .where(eq(orders.id, order.id))
        .returning({
          id: orders.id,
          paymentMethod: orders.paymentMethod,
          paymentStatus: orders.paymentStatus,
        });
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'order.payment.cash',
        targetType: 'order',
        targetId: order.id,
        summary: {
          method: 'cash',
          amount: order.totalAmount,
          currency: order.currency,
        },
      });
      return { kind: 'updated' as const, order: updated };
    });
    if (result.kind === 'missing') {
      sendError(reply, 404, 'NOT_FOUND', 'api.orders.notFound', request.id);
      return;
    }
    if (result.kind !== 'updated') {
      sendError(
        reply,
        409,
        'CONFLICT',
        'api.payments.cannotMarkCashPaid',
        request.id,
      );
      return;
    }
    if (result.order) {
      await syncOrderRetentionChannels({
        database,
        taskQueue,
        organizationId: admin.organizationId!,
        orderId: result.order.id,
        versionTag: `cash-paid-${Date.now()}`,
        orderArchiveDir,
        logger: request.log,
      });
      await enqueueFeishuAlert(taskQueue, admin.organizationId!, {
        eventType: 'order.paid',
        entityId: result.order.id,
        text: `[Order Paid] #${result.order.id.slice(0, 8)} · cash`,
      }).catch(() => undefined);
    }
    reply.send({ data: result.order });
  });

  app.delete('/api/v1/admin/orders/:id/cash-payment', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requireOrderAdmin(request, reply, database);
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.orders.notFound', request.id);
      return;
    }
    const result = await database.transaction(async (transaction) => {
      const [order] = await transaction
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.id, id),
            eq(orders.organizationId, admin.organizationId!),
          ),
        )
        .for('update')
        .limit(1);
      if (!order) return { kind: 'missing' as const };
      if (
        order.status === 'cancelled' ||
        order.paymentStatus !== 'paid' ||
        order.paymentMethod !== 'cash'
      ) {
        return { kind: 'invalid' as const };
      }
      const [updated] = await transaction
        .update(orders)
        .set({
          paymentMethod: null,
          paymentStatus: 'unpaid',
          updatedAt: new Date(),
        })
        .where(eq(orders.id, order.id))
        .returning({
          id: orders.id,
          paymentMethod: orders.paymentMethod,
          paymentStatus: orders.paymentStatus,
        });
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'order.payment.cash_revoked',
        targetType: 'order',
        targetId: order.id,
        summary: {
          method: 'cash',
          amount: order.totalAmount,
          currency: order.currency,
        },
      });
      return { kind: 'updated' as const, order: updated };
    });
    if (result.kind === 'missing') {
      sendError(reply, 404, 'NOT_FOUND', 'api.orders.notFound', request.id);
      return;
    }
    if (result.kind !== 'updated') {
      sendError(
        reply,
        409,
        'CONFLICT',
        'api.payments.cannotRevokeCashPayment',
        request.id,
      );
      return;
    }
    if (result.order) {
      await syncOrderRetentionChannels({
        database,
        taskQueue,
        organizationId: admin.organizationId!,
        orderId: result.order.id,
        versionTag: `cash-revoked-${Date.now()}`,
        orderArchiveDir,
        logger: request.log,
      });
    }
    reply.send({ data: result.order });
  });

  app.register(async (webhookApp) => {
    webhookApp.decorateRequest('stripeRawBody', null);
    webhookApp.removeContentTypeParser('application/json');
    webhookApp.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (request, body, done) => {
        const rawBody = typeof body === 'string' ? Buffer.from(body) : body;
        (request as FastifyRequest).stripeRawBody = rawBody;
        try {
          done(null, JSON.parse(rawBody.toString('utf8')) as unknown);
        } catch (error) {
          done(error as Error, undefined);
        }
      },
    );
    webhookApp.post('/api/v1/webhooks/stripe', async (request, reply) => {
      if (!stripeWebhookSecret || !request.stripeRawBody) {
        sendError(
          reply,
          503,
          'INTERNAL_ERROR',
          'api.payments.webhookUnavailable',
          request.id,
        );
        return;
      }
      const signatureHeader = request.headers['stripe-signature'];
      if (
        !verifyStripeSignature(
          request.stripeRawBody,
          Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader,
          stripeWebhookSecret,
        )
      ) {
        sendError(
          reply,
          400,
          'VALIDATION_ERROR',
          'api.payments.invalidStripeSignature',
          request.id,
        );
        return;
      }
      const envelope = stripeEventEnvelopeSchema.safeParse(request.body);
      if (!envelope.success) {
        sendError(
          reply,
          400,
          'VALIDATION_ERROR',
          'api.payments.invalidStripeEvent',
          request.id,
        );
        return;
      }
      const { id: eventId, type: eventType } = envelope.data;
      const handledTypes = new Set([
        'checkout.session.completed',
        'checkout.session.async_payment_succeeded',
        'checkout.session.async_payment_failed',
        'checkout.session.expired',
      ]);
      if (!handledTypes.has(eventType)) {
        reply.send({ received: true });
        return;
      }
      const checkoutSession = stripeCheckoutSessionSchema.safeParse(
        envelope.data.data.object,
      );
      if (!checkoutSession.success) {
        sendError(
          reply,
          400,
          'VALIDATION_ERROR',
          'api.payments.invalidStripeCheckoutEvent',
          request.id,
        );
        return;
      }
      const event: StripeEvent = {
        id: eventId,
        type: eventType,
        data: { object: checkoutSession.data },
      };
      const orderId = event.data.object.metadata.order_id;
      const txResult = await database.transaction(async (transaction) => {
        const [order] = await transaction
          .select()
          .from(orders)
          .where(eq(orders.id, orderId))
          .for('update')
          .limit(1);
        if (
          !order ||
          order.stripeSessionId !== event.data.object.id ||
          order.totalAmount !== event.data.object.amount_total ||
          order.currency.toLowerCase() !==
            event.data.object.currency.toLowerCase()
        )
          return { matched: false as const };
        const [inserted] = await transaction
          .insert(stripeWebhookEvents)
          .values({ id: event.id, orderId, eventType: event.type })
          .onConflictDoNothing()
          .returning({ id: stripeWebhookEvents.id });
        if (
          !inserted ||
          order.status === 'cancelled' ||
          order.paymentStatus === 'paid'
        )
          return { matched: true as const };
        const success =
          (event.type === 'checkout.session.completed' &&
            event.data.object.payment_status === 'paid') ||
          (event.type === 'checkout.session.async_payment_succeeded' &&
            event.data.object.payment_status === 'paid');
        const failure =
          event.type === 'checkout.session.async_payment_failed' ||
          event.type === 'checkout.session.expired';
        if (!success && !failure) return { matched: true as const };
        const paymentStatus = success ? 'paid' : 'failed';
        await transaction
          .update(orders)
          .set({
            paymentMethod: 'stripe',
            paymentStatus,
            updatedAt: new Date(),
          })
          .where(eq(orders.id, order.id));
        await transaction.insert(auditLogs).values({
          organizationId: order.organizationId,
          action: success
            ? 'order.payment.stripe'
            : 'order.payment.stripe_failed',
          targetType: 'order',
          targetId: order.id,
          summary: { eventType: event.type, eventId: event.id },
        });
        return {
          matched: true as const,
          updatedOrderId: order.id,
          organizationId: order.organizationId,
          paymentStatus,
        };
      });
      if (!txResult.matched) {
        sendError(
          reply,
          400,
          'VALIDATION_ERROR',
          'api.payments.stripeEventMismatch',
          request.id,
        );
        return;
      }
      if (txResult.updatedOrderId) {
        await syncOrderRetentionChannels({
          database,
          taskQueue,
          organizationId: txResult.organizationId,
          orderId: txResult.updatedOrderId,
          versionTag: `stripe-${txResult.paymentStatus}`,
          orderArchiveDir,
          logger: request.log,
        });
        if (txResult.paymentStatus === 'paid') {
          await enqueueFeishuAlert(taskQueue, txResult.organizationId, {
            eventType: 'order.paid',
            entityId: txResult.updatedOrderId,
            text: `[Order Paid] #${txResult.updatedOrderId.slice(0, 8)} · stripe`,
          }).catch(() => undefined);
        }
      }
      reply.send({ received: true });
    });
  });
}
