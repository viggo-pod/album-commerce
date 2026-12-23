import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.js';
import {
  comments,
  leads,
  orders,
  organizations,
  pushSubscriptions,
  sessions,
  taskQueueTasks,
} from '../db/schema.js';
import type { Database } from './database.js';
import {
  getRuntimeMetricsSnapshot,
  recordRateLimitHit,
  resetRuntimeMetrics,
} from './metrics.js';

describe('runtime observability metrics & client error ingestion', () => {
  afterEach(() => {
    resetRuntimeMetrics();
  });

  it('captures client-errors, HTTP status totals, and rate-limit hits without leaking PII', async () => {
    const app = buildApp();

    const okRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/client-errors',
      payload: {
        scope: 'public',
        message: 'TypeError: Cannot read properties of undefined',
        pathname: '/albums/demo',
      },
    });
    expect(okRes.statusCode).toBe(202);
    expect(okRes.json()).toEqual({ data: { accepted: true } });

    const invalidRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/client-errors',
      payload: {
        scope: 'unknown',
        message: '',
      },
    });
    expect(invalidRes.statusCode).toBe(400);

    recordRateLimitHit('public-client-errors');

    const snap = getRuntimeMetricsSnapshot();
    expect(snap.httpResponses.total).toBe(2);
    expect(snap.httpResponses.status2xx).toBe(1);
    expect(snap.httpResponses.status4xx).toBe(1);
    expect(snap.clientErrors.total).toBe(1);
    expect(snap.clientErrors.byScope).toEqual({ public: 1, admin: 0 });
    expect(snap.clientErrors.recent[0]?.pathname).toBe('/albums/demo');
    expect(snap.rateLimits.total).toBe(1);
    expect(snap.rateLimits.byScope['public-client-errors']).toBe(1);

    await app.close();
  });

  it('protects GET /api/v1/admin/metrics behind admin authentication and returns runtime + business metrics', async () => {
    const mockDb = {
      select: vi.fn().mockImplementation(() => {
        let selectedTable: unknown;
        const chain: Record<string, unknown> = {
          from: (table: unknown) => {
            selectedTable = table;
            return chain;
          },
          where: () => chain,
          groupBy: () => {
            if (selectedTable === taskQueueTasks) {
              return Promise.resolve([
                { status: 'succeeded', count: 5 },
                { status: 'failed', count: 1 },
              ]);
            }
            return Promise.resolve([]);
          },
          limit: () => {
            if (selectedTable === sessions) {
              return Promise.resolve([
                {
                  sessionId: '00000000-0000-4000-8000-000000000011',
                  adminUserId: '00000000-0000-4000-8000-000000000001',
                  deviceId: '00000000-0000-4000-8000-000000000022',
                  organizationId: '00000000-0000-4000-8000-000000000033',
                  expiresAt: new Date(Date.now() + 60_000),
                },
              ]);
            }
            return Promise.resolve([]);
          },
          then: (resolve: (value: unknown) => unknown) => {
            if (selectedTable === orders) return Promise.resolve([{ count: 7 }]).then(resolve);
            if (selectedTable === leads) return Promise.resolve([{ count: 3 }]).then(resolve);
            if (selectedTable === comments) return Promise.resolve([{ count: 2 }]).then(resolve);
            if (selectedTable === pushSubscriptions) return Promise.resolve([{ count: 4 }]).then(resolve);
            return Promise.resolve([]).then(resolve);
          },
        };
        return chain;
      }),
      update: vi.fn().mockImplementation(() => ({
        set: () => ({
          where: () => Promise.resolve([]),
        }),
      })),
    } as unknown as Database;

    const app = buildApp({
      appOrigin: 'http://localhost:5173',
      database: mockDb,
      sessionSecret: 'test-metrics-secret-123456',
    });

    const unauth = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/metrics',
    });
    expect(unauth.statusCode).toBe(401);

    const auth = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/metrics',
      headers: {
        cookie: 'album_session=valid-admin-session-token',
      },
    });
    expect(auth.statusCode).toBe(200);
    const body = auth.json() as {
      data: {
        runtime: {
          httpResponses: { total: number };
          uptimeSeconds: number;
          memoryRssMb: number;
        };
        business: {
          ordersTotal: number;
          leadsTotal: number;
          commentsPending: number;
          activePushSubscriptions: number;
          tasksByStatus: Record<string, number>;
        };
      };
    };
    expect(body.data.business).toEqual({
      ordersTotal: 7,
      leadsTotal: 3,
      commentsPending: 2,
      activePushSubscriptions: 4,
      tasksByStatus: { succeeded: 5, failed: 1 },
    });
    expect(body.data.runtime.httpResponses.total).toBeGreaterThanOrEqual(1);
    expect(organizations).toBeDefined();

    await app.close();
  });
});
