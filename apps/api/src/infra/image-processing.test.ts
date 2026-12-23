import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

import {
  calculatePerceptualHash,
  mediaSimilarityMatch,
  perceptualSimilarity,
} from './image-processing.js';

describe('media similarity matching', () => {
  it('falls back to shared filename keywords when either hash is unavailable', () => {
    expect(
      mediaSimilarityMatch(
        'spring-coat-blue.png',
        'spring-coat-detail.png',
        null,
        'f'.repeat(64),
      ),
    ).toEqual({ similarity: 0.5, reason: 'filename' });
  });

  it('falls back to shared Chinese filename keywords', () => {
    expect(
      mediaSimilarityMatch(
        '春季连衣裙-蓝色.png',
        '连衣裙-细节图.png',
        null,
        null,
      ),
    ).toEqual({ similarity: 0.5, reason: 'filename' });
  });

  it('ranks matching perceptual hashes ahead of filename matching', () => {
    expect(
      mediaSimilarityMatch(
        'spring-coat-blue.png',
        'unrelated-name.png',
        'f'.repeat(64),
        'f'.repeat(64),
      ),
    ).toEqual({ similarity: 1, reason: 'perceptual_hash' });
  });

  it('does not return candidates with neither a matching hash nor keyword', () => {
    expect(
      mediaSimilarityMatch(
        'spring-coat-blue.png',
        'summer-dress-red.png',
        null,
        null,
      ),
    ).toBeNull();
  });

  it('includes color in hashes for flat images while preserving nearby colors', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'media-hash-test-'));
    const redPath = join(directory, 'red.png');
    const nearbyRedPath = join(directory, 'nearby-red.png');
    const bluePath = join(directory, 'blue.png');
    try {
      await sharp({
        create: {
          width: 32,
          height: 32,
          channels: 3,
          background: '#e53935',
        },
      })
        .png()
        .toFile(redPath);
      await sharp({
        create: {
          width: 32,
          height: 32,
          channels: 3,
          background: '#d94338',
        },
      })
        .png()
        .toFile(nearbyRedPath);
      await sharp({
        create: {
          width: 32,
          height: 32,
          channels: 3,
          background: '#1749d2',
        },
      })
        .png()
        .toFile(bluePath);

      const redHash = await calculatePerceptualHash(redPath);
      const redBytes = await readFile(redPath);
      await expect(calculatePerceptualHash(redBytes)).resolves.toBe(redHash);
      const nearbyRedHash = await calculatePerceptualHash(nearbyRedPath);
      const blueHash = await calculatePerceptualHash(bluePath);
      expect(redHash).not.toBe(blueHash);
      expect(perceptualSimilarity(redHash, blueHash)).toBeLessThan(0.55);
      expect(perceptualSimilarity(redHash.slice(0, 64), blueHash)).toBe(0);
      expect(
        mediaSimilarityMatch('red.png', 'blue.png', redHash, blueHash),
      ).toBeNull();
      expect(
        mediaSimilarityMatch(
          'red-item.png',
          'nearby-red-item.png',
          redHash,
          nearbyRedHash,
        ),
      ).toMatchObject({ reason: 'perceptual_hash' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
