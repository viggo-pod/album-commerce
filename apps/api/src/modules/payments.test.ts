import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  createStripeCheckoutSession,
  verifyStripeSignature,
} from './payments.js';

describe('verifyStripeSignature', () => {
  it('accepts a matching signature within the timestamp tolerance', () => {
    const body = Buffer.from('{"id":"evt_test"}');
    const timestamp = 1_800_000_000;
    const secret = 'whsec_test_secret';
    const signature = createHmac('sha256', secret)
      .update(`${timestamp}.`)
      .update(body)
      .digest('hex');

    expect(
      verifyStripeSignature(
        body,
        `t=${timestamp},v1=${signature}`,
        secret,
        timestamp,
      ),
    ).toBe(true);
  });

  it('rejects changed bodies, stale timestamps, and missing signatures', () => {
    const body = Buffer.from('{"id":"evt_test"}');
    const timestamp = 1_800_000_000;
    const secret = 'whsec_test_secret';
    const signature = createHmac('sha256', secret)
      .update(`${timestamp}.`)
      .update(body)
      .digest('hex');

    expect(
      verifyStripeSignature(
        Buffer.from('{"id":"evt_other"}'),
        `t=${timestamp},v1=${signature}`,
        secret,
        timestamp,
      ),
    ).toBe(false);
    expect(
      verifyStripeSignature(
        body,
        `t=${timestamp},v1=${signature}`,
        secret,
        timestamp + 301,
      ),
    ).toBe(false);
    expect(verifyStripeSignature(body, undefined, secret, timestamp)).toBe(
      false,
    );
  });
});

describe('createStripeCheckoutSession', () => {
  it('uses the immutable order total and provider idempotency key', async () => {
    let requestBody = '';
    let idempotencyKey = '';
    const session = await createStripeCheckoutSession({
      apiKey: 'sk_test_fake',
      amount: 2000,
      currency: 'AUD',
      idempotencyKey: 'order-123-attempt-1',
      items: [{ name: 'Product / Red', quantity: 2, unitAmount: 1000 }],
      orderId: '8a8b38d9-dcff-4f7f-88a5-9d8f7eb9cdef',
      origin: 'https://shop.example.test',
      fetcher: async (_input, init) => {
        requestBody = String(init?.body);
        idempotencyKey =
          new Headers(init?.headers).get('idempotency-key') ?? '';
        return new Response(
          JSON.stringify({
            id: 'cs_test_order',
            url: 'https://checkout.stripe.com/c/pay/cs_test_order',
            expires_at: 1_800_000_000,
          }),
          { status: 200 },
        );
      },
    });

    expect(session.id).toBe('cs_test_order');
    expect(idempotencyKey).toBe('order-123-attempt-1');
    expect(requestBody).toContain(
      'line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=1000',
    );
    expect(requestBody).toContain(
      'metadata%5Border_id%5D=8a8b38d9-dcff-4f7f-88a5-9d8f7eb9cdef',
    );
    expect(requestBody).toContain(
      'success_url=https%3A%2F%2Fshop.example.test%2Forders%2F8a8b38d9-dcff-4f7f-88a5-9d8f7eb9cdef%3Fsession_id%3D%7BCHECKOUT_SESSION_ID%7D',
    );
    expect(requestBody).toContain(
      'cancel_url=https%3A%2F%2Fshop.example.test%2Forders%2F8a8b38d9-dcff-4f7f-88a5-9d8f7eb9cdef%3Fcancelled%3D1',
    );
  });

  it('rejects a session request that does not total the saved order amount', async () => {
    await expect(
      createStripeCheckoutSession({
        apiKey: 'sk_test_fake',
        amount: 2000,
        currency: 'AUD',
        idempotencyKey: 'order-123-attempt-1',
        items: [{ name: 'Product', quantity: 1, unitAmount: 1000 }],
        orderId: '8a8b38d9-dcff-4f7f-88a5-9d8f7eb9cdef',
        origin: 'https://shop.example.test',
        fetcher: async () => {
          throw new Error('fetch must not run for an invalid snapshot');
        },
      }),
    ).rejects.toThrow('Checkout line items do not match the order snapshot');
  });

  it('sends the saved discounted total as one Checkout line item', async () => {
    let requestBody = '';
    await createStripeCheckoutSession({
      apiKey: 'sk_test_fake',
      amount: 1800,
      currency: 'AUD',
      discountAmount: 200,
      idempotencyKey: 'order-123-attempt-1',
      items: [{ name: 'Product / Red', quantity: 2, unitAmount: 1000 }],
      orderId: '8a8b38d9-dcff-4f7f-88a5-9d8f7eb9cdef',
      origin: 'https://shop.example.test',
      fetcher: async (_input, init) => {
        requestBody = String(init?.body);
        return new Response(
          JSON.stringify({
            id: 'cs_test_order_discount',
            url: 'https://checkout.stripe.com/c/pay/cs_test_order_discount',
            expires_at: 1_800_000_000,
          }),
          { status: 200 },
        );
      },
    });

    expect(requestBody).toContain(
      'line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=1800',
    );
    expect(requestBody).toContain('Order+total+after+coupon');
    expect(requestBody).not.toContain('Product+%2F+Red');
  });
});
