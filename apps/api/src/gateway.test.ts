import { describe, expect, it } from 'vitest';

import { API_MANIFEST, apiPaths } from '@album-commerce/contracts';

import { buildApp } from './app.js';
import { hasGatewayManifestEntry } from './gateway.js';

describe('API Gateway', () => {
  it('mounts health probes with standard gateway security headers', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: apiPaths.health.live });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    await app.close();
  });

  it('keeps API_MANIFEST unique and synchronized with gateway routes', () => {
    const seenIds = new Set<string>();
    const seenPairs = new Set<string>();

    for (const item of API_MANIFEST) {
      expect(seenIds.has(item.id)).toBe(false);
      seenIds.add(item.id);
      const pair = `${item.method} ${item.path}`;
      expect(seenPairs.has(pair)).toBe(false);
      seenPairs.add(pair);
      expect(hasGatewayManifestEntry(item.method, item.path)).toBe(true);
    }

    expect(API_MANIFEST.length).toBeGreaterThanOrEqual(130);
  });
});
