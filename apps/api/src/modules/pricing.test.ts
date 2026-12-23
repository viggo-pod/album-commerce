import { describe, expect, it } from 'vitest';

import { resolveUnitPrice, validateMixBatchQuantities } from './pricing.js';

const start = new Date('2026-01-01T00:00:00.000Z');
const now = new Date('2026-06-01T00:00:00.000Z');

const rule = (
  input: Partial<Parameters<typeof resolveUnitPrice>[0]['rules'][number]>,
) => ({
  id: 'rule-1',
  pricingGroupId: 'group-a',
  productId: 'product-a',
  variantId: null,
  minQuantity: 1,
  priceAmount: 800,
  currency: 'USD',
  validFrom: start,
  validUntil: null,
  ...input,
});

describe('resolveUnitPrice', () => {
  it('uses the latest applicable quantity tier for the group and target', () => {
    const result = resolveUnitPrice({
      pricingGroupId: 'group-a',
      productId: 'product-a',
      variantId: null,
      quantity: 25,
      now,
      basePriceAmount: 1000,
      baseCurrency: 'USD',
      rules: [
        rule({ minQuantity: 1, priceAmount: 900 }),
        rule({ id: 'tier', minQuantity: 20, priceAmount: 700 }),
      ],
    });

    expect(result).toMatchObject({
      priceAmount: 700,
      currency: 'USD',
      minQuantity: 20,
    });
  });

  it('prefers a matching variant rule to a product rule', () => {
    const result = resolveUnitPrice({
      pricingGroupId: 'group-a',
      productId: 'product-a',
      variantId: 'variant-a',
      quantity: 10,
      now,
      basePriceAmount: 1000,
      baseCurrency: 'USD',
      rules: [
        rule({ priceAmount: 900 }),
        rule({ id: 'variant', variantId: 'variant-a', priceAmount: 750 }),
      ],
    });

    expect(result?.priceAmount).toBe(750);
  });

  it('uses the target-specific quantity for product and variant tiers', () => {
    const rules = [
      rule({ minQuantity: 1, priceAmount: 900 }),
      rule({ id: 'product-tier', minQuantity: 5, priceAmount: 700 }),
      rule({
        id: 'variant-tier',
        variantId: 'variant-a',
        minQuantity: 4,
        priceAmount: 600,
      }),
    ];

    expect(
      resolveUnitPrice({
        pricingGroupId: 'group-a',
        productId: 'product-a',
        variantId: 'variant-a',
        quantity: 1,
        productQuantity: 5,
        now,
        basePriceAmount: 1000,
        baseCurrency: 'USD',
        rules,
      })?.priceAmount,
    ).toBe(700);
    expect(
      resolveUnitPrice({
        pricingGroupId: 'group-a',
        productId: 'product-a',
        variantId: 'variant-a',
        quantity: 4,
        productQuantity: 5,
        now,
        basePriceAmount: 1000,
        baseCurrency: 'USD',
        rules,
      })?.priceAmount,
    ).toBe(600);
  });

  it('ignores other groups and enforces half-open validity windows', () => {
    const result = resolveUnitPrice({
      pricingGroupId: 'group-a',
      productId: 'product-a',
      variantId: null,
      quantity: 10,
      now: new Date('2026-07-01T00:00:00.000Z'),
      basePriceAmount: 1000,
      baseCurrency: 'USD',
      rules: [
        rule({
          id: 'other-group',
          pricingGroupId: 'group-b',
          priceAmount: 100,
        }),
        rule({
          id: 'expired',
          priceAmount: 200,
          validUntil: new Date('2026-07-01T00:00:00.000Z'),
        }),
      ],
    });

    expect(result?.priceAmount).toBe(1000);
  });

  it('includes a rule at its valid-from boundary', () => {
    const result = resolveUnitPrice({
      pricingGroupId: 'group-a',
      productId: 'product-a',
      variantId: null,
      quantity: 1,
      now,
      basePriceAmount: 1000,
      baseCurrency: 'USD',
      rules: [rule({ validFrom: now, priceAmount: 850 })],
    });

    expect(result?.priceAmount).toBe(850);
  });

  it('falls back to the base price when no group rule applies', () => {
    const result = resolveUnitPrice({
      pricingGroupId: 'group-a',
      productId: 'product-a',
      variantId: null,
      quantity: 1,
      now,
      basePriceAmount: 1000,
      baseCurrency: 'USD',
      rules: [],
    });

    expect(result).toMatchObject({
      priceAmount: 1000,
      currency: 'USD',
      minQuantity: 1,
    });
  });
});

describe('validateMixBatchQuantities', () => {
  it('allows same-product variants in the same named mix batch to meet the MOQ together', () => {
    expect(() =>
      validateMixBatchQuantities([
        {
          productId: 'product-a',
          variantId: 'v1',
          quantity: 3,
          minOrderQuantity: 6,
          mixBatchRule: 'spring',
        },
        {
          productId: 'product-a',
          variantId: 'v2',
          quantity: 3,
          minOrderQuantity: 6,
          mixBatchRule: 'spring',
        },
      ]),
    ).not.toThrow();
  });

  it('rejects quantities split across products or mix batches', () => {
    expect(() =>
      validateMixBatchQuantities([
        {
          productId: 'product-a',
          variantId: 'v1',
          quantity: 3,
          minOrderQuantity: 6,
          mixBatchRule: 'spring',
        },
        {
          productId: 'product-a',
          variantId: 'v2',
          quantity: 3,
          minOrderQuantity: 6,
          mixBatchRule: 'summer',
        },
      ]),
    ).toThrow(/minimum order quantity/i);
  });

  it('keeps delimiter-containing batch labels separate from product boundaries', () => {
    expect(() =>
      validateMixBatchQuantities([
        {
          productId: 'product-a',
          variantId: 'v1',
          quantity: 1,
          minOrderQuantity: 2,
          mixBatchRule: 'batch:mix:product-b',
        },
        {
          productId: 'product-a:mix:batch',
          variantId: 'v2',
          quantity: 1,
          minOrderQuantity: 2,
          mixBatchRule: 'product-b',
        },
      ]),
    ).toThrow(/minimum order quantity/i);
  });
});
