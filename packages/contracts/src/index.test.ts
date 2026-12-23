import { describe, expect, it } from 'vitest';

import {
  API_MANIFEST,
  apiPaths,
  albumVisibilitySchema,
  apiErrorSchema,
  arrivalNotifyModeSchema,
  createOrderSchema,
  interactionStateSchema,
  featureFlagsSchema,
  localeSchema,
  newArrivalConfigSchema,
  productAvailabilitySchema,
  themeSettingsSchema,
} from './index.js';

describe('shared MVP schemas', () => {
  it('keeps public interaction and reserved visibility values explicit', () => {
    expect(albumVisibilitySchema.parse('password_later')).toBe(
      'password_later',
    );
    expect(productAvailabilitySchema.parse('contact_for_price')).toBe(
      'contact_for_price',
    );
    expect(
      interactionStateSchema.parse({
        reaction: null,
        interested: false,
        favorite: true,
      }),
    ).toEqual({ reaction: null, interested: false, favorite: true });
  });
});

describe('design system schemas', () => {
  it('keeps locale, feature flags, and theme inputs bounded', () => {
    expect(localeSchema.parse('zh-CN')).toBe('zh-CN');
    expect(
      featureFlagsSchema.parse({
        comments: false,
        analytics: true,
        stripePayment: true,
      }),
    ).toEqual({ comments: false, analytics: true, stripePayment: true });
    expect(
      themeSettingsSchema.parse({
        primaryColor: '#1f2937',
        accentColor: '#0f766e',
      }),
    ).toEqual({ primaryColor: '#1f2937', accentColor: '#0f766e' });
    expect(() => themeSettingsSchema.parse({ primaryColor: 'red' })).toThrow();
    expect(arrivalNotifyModeSchema.parse('silent')).toBe('silent');
    expect(newArrivalConfigSchema.parse({})).toEqual({
      enabled: true,
      windowSeconds: 600,
      dailyCapPerVisitor: 3,
    });
    expect(() =>
      newArrivalConfigSchema.parse({ windowSeconds: 60 }),
    ).toThrow();
    expect(() =>
      newArrivalConfigSchema.parse({ windowSeconds: 1_801 }),
    ).toThrow();
  });
});

describe('apiErrorSchema', () => {
  it('accepts the shared API error format', () => {
    expect(
      apiErrorSchema.parse({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          requestId: 'request-1',
        },
      }),
    ).toBeDefined();
  });
});

describe('createOrderSchema', () => {
  it('accepts an explicit consented order and rejects client prices and duplicate variants', () => {
    const base = {
      idempotencyKey: '2e50c8d4-fc51-43be-9e07-cb3509e22bd4',
      contact: 'buyer@example.test',
      consent: true,
      items: [
        {
          productId: '2e50c8d4-fc51-43be-9e07-cb3509e22bd4',
          variantId: null,
          quantity: 3,
        },
      ],
    };
    expect(createOrderSchema.safeParse(base).success).toBe(true);
    expect(
      createOrderSchema.safeParse({ ...base, couponCode: 'SAVE10' }).success,
    ).toBe(true);
    expect(
      createOrderSchema.safeParse({
        ...base,
        unitPriceAmount: 1,
      }).success,
    ).toBe(false);
    expect(
      createOrderSchema.safeParse({
        ...base,
        items: [base.items[0], base.items[0]],
      }).success,
    ).toBe(false);
  });
});

describe('API_MANIFEST and apiPaths lifecycle actions', () => {
  it('exposes product draft and comment restore endpoints', () => {
    expect(API_MANIFEST.some((ep) => ep.id === 'admin.products.draft')).toBe(
      true,
    );
    expect(API_MANIFEST.some((ep) => ep.id === 'admin.comments.restore')).toBe(
      true,
    );
    expect(apiPaths.admin.productAction('p-1', 'draft')).toBe(
      '/api/v1/admin/products/p-1/draft',
    );
    expect(apiPaths.admin.commentAction('c-1', 'restore')).toBe(
      '/api/v1/admin/comments/c-1/restore',
    );
  });
});


