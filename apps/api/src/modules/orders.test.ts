import { describe, expect, it } from 'vitest';

import { calculateCouponDiscount } from './orders.js';

const now = new Date('2026-11-06T12:00:00.000Z');
const coupon = {
  isActive: true,
  startsAt: new Date('2026-11-06T11:00:00.000Z'),
  expiresAt: new Date('2026-11-06T13:00:00.000Z'),
  currency: 'AUD',
  minimumSubtotalAmount: 1000,
  discountType: 'fixed' as const,
  discountValue: 250,
};

describe('calculateCouponDiscount', () => {
  it('calculates fixed and percentage discounts in minor units', () => {
    expect(calculateCouponDiscount(coupon, 2000, 'AUD', now)).toBe(250);
    expect(
      calculateCouponDiscount(
        { ...coupon, discountType: 'percentage', discountValue: 1250 },
        2000,
        'AUD',
        now,
      ),
    ).toBe(250);
  });

  it('rejects disabled, wrong-currency, below-minimum, and inactive-window coupons', () => {
    expect(
      calculateCouponDiscount({ ...coupon, isActive: false }, 2000, 'AUD', now),
    ).toBeNull();
    expect(calculateCouponDiscount(coupon, 2000, 'USD', now)).toBeNull();
    expect(calculateCouponDiscount(coupon, 999, 'AUD', now)).toBeNull();
    expect(
      calculateCouponDiscount(
        { ...coupon, startsAt: now },
        2000,
        'AUD',
        new Date(now.getTime() - 1),
      ),
    ).toBeNull();
    expect(
      calculateCouponDiscount({ ...coupon, expiresAt: now }, 2000, 'AUD', now),
    ).toBeNull();
  });

  it('accepts the inclusive start and minimum boundaries but rejects zero or full discounts', () => {
    expect(
      calculateCouponDiscount({ ...coupon, startsAt: now }, 1000, 'AUD', now),
    ).toBe(250);
    expect(
      calculateCouponDiscount(
        { ...coupon, discountValue: 0, minimumSubtotalAmount: null },
        1000,
        'AUD',
        now,
      ),
    ).toBeNull();
    expect(
      calculateCouponDiscount(
        { ...coupon, discountValue: 1000, minimumSubtotalAmount: null },
        1000,
        'AUD',
        now,
      ),
    ).toBeNull();
    expect(
      calculateCouponDiscount(
        { ...coupon, discountType: 'percentage', discountValue: 1 },
        1000,
        'AUD',
        now,
      ),
    ).toBeNull();
  });
});
