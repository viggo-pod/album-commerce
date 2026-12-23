import { describe, expect, it } from 'vitest';
import { generateDefaultVisitorName } from './visitor-profile.js';

describe('visitor-profile', () => {
  it('generates User.<6-char base62> default usernames', () => {
    const samples = Array.from({ length: 20 }, () => generateDefaultVisitorName());
    for (const name of samples) {
      expect(name).toMatch(/^User\.[0-9A-Za-z]{6}$/);
    }
    expect(new Set(samples).size).toBeGreaterThan(1);
  });
});
