import { describe, expect, it } from 'vitest';

import { tryIndexMediaHash } from './media.js';
import type { StorageAdapter } from '../infra/storage.js';

describe('media similarity indexing', () => {
  it('returns no hash when the original object cannot be read', async () => {
    const storage = {
      openRead: () => {
        throw new Error('object is unavailable');
      },
    } satisfies Pick<StorageAdapter, 'openRead'>;

    await expect(
      tryIndexMediaHash(storage, { storageKey: 'media/missing/original.png' }),
    ).resolves.toBeNull();
  });
});
