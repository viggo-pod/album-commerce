import { describe, expect, it } from 'vitest';

import { albumPatchSchema } from './albums.js';
import { productSearchQuerySchema } from './product-search.js';
import { productPatchSchema } from './products.js';

describe('partial update schemas', () => {
  it('does not apply create defaults to album patches', () => {
    expect(albumPatchSchema.parse({ allowDownload: true })).toEqual({
      allowDownload: true,
    });
  });

  it('does not apply create defaults to product patches', () => {
    expect(productPatchSchema.parse({ name: 'Updated' })).toEqual({
      name: 'Updated',
    });
  });

  it('accepts product specifications and rejects retired password_later album visibility', () => {
    expect(
      productPatchSchema.parse({ specification: 'Cotton, 220gsm' }),
    ).toEqual({ specification: 'Cotton, 220gsm' });
    expect(albumPatchSchema.parse({ visibility: 'private' })).toEqual({
      visibility: 'private',
    });
    expect(
      albumPatchSchema.safeParse({ visibility: 'password_later' }).success,
    ).toBe(false);
  });

  it('normalizes date-only createdTo to end of UTC day while preserving timestamps', () => {
    const parsedDateOnly = productSearchQuerySchema.parse({
      createdFrom: '2026-12-10',
      createdTo: '2026-12-10',
    });
    expect(parsedDateOnly.createdFrom?.toISOString()).toBe('2026-12-10T00:00:00.000Z');
    expect(parsedDateOnly.createdTo?.toISOString()).toBe('2026-12-10T23:59:59.999Z');

    const parsedTimestamp = productSearchQuerySchema.parse({
      createdTo: '2026-12-10T12:30:00.000Z',
    });
    expect(parsedTimestamp.createdTo?.toISOString()).toBe('2026-12-10T12:30:00.000Z');
  });
});
