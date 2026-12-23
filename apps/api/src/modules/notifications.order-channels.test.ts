import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { orderItems, orders, storeSettings } from '../db/schema.js';
import type { Database } from '../infra/database.js';
import type { TaskRecord } from '../infra/task-queue.js';
import {
  extractBuyerEmail,
  formatMinorCurrencyAmount,
  getGoogleDriveAccessToken,
  runOrderGdriveArchiveTask,
  runOrderReceiptEmailTask,
  sendFeishuWebhookMessage,
  signFeishuTimestamp,
  writeLocalOrderArchive,
  type OrderArchiveSnapshot,
} from './notifications.js';

function createChain(rows: unknown[]) {
  const promise = Promise.resolve(rows);
  const chain: Record<string, unknown> = {
    from: () => chain,
    where: () => chain,
    limit: () => promise,
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

describe('order 3-channel archival, Feishu webhook, and buyer-only email receipt', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  const baseSnapshot: OrderArchiveSnapshot = {
    schemaVersion: 1,
    orderId: '11111111-1111-4111-8111-111111111111',
    organizationId: '00000000-0000-4000-8000-000000000001',
    status: 'submitted',
    paymentStatus: 'unpaid',
    paymentMethod: null,
    currency: 'USD',
    subtotalAmount: 12000,
    discountAmount: 2000,
    couponCode: 'VIP20',
    totalAmount: 10000,
    name: 'Alice',
    contact: 'buyer@client.example.org',
    createdAt: '2026-12-17T10:00:00.000Z',
    updatedAt: '2026-12-17T10:00:00.000Z',
    archivedAt: '2026-12-17T10:00:00.000Z',
    items: [
      {
        id: '22222222-2222-4222-8222-222222222222',
        productId: '33333333-3333-4333-8333-333333333333',
        variantId: null,
        productName: 'Silk Jacket',
        variantName: 'Black M',
        itemSpecification: 'Silk',
        quantity: 2,
        unitPriceAmount: 6000,
        lineTotalAmount: 12000,
        currency: 'USD',
      },
    ],
  };

  it('writes and updates local Linux order archive atomically with 0700/0600 permissions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ac-orders-'));
    tempDirs.push(dir);

    const filePath = await writeLocalOrderArchive(dir, baseSnapshot);
    expect(filePath).toBe(
      join(dir, '2026-12', `${baseSnapshot.orderId}.json`),
    );

    const dirStat = await stat(dir);
    const monthStat = await stat(join(dir, '2026-12'));
    const fileStat = await stat(filePath);
    expect(dirStat.mode & 0o777).toBe(0o700);
    expect(monthStat.mode & 0o777).toBe(0o700);
    expect(fileStat.mode & 0o777).toBe(0o600);

    await writeLocalOrderArchive(dir, {
      ...baseSnapshot,
      status: 'accepted',
      paymentStatus: 'paid',
      paymentMethod: 'cash',
    });
    const parsed = JSON.parse(await readFile(filePath, 'utf8')) as OrderArchiveSnapshot;
    expect(parsed.status).toBe('accepted');
    expect(parsed.paymentStatus).toBe('paid');

    await expect(
      writeLocalOrderArchive(dir, {
        ...baseSnapshot,
        orderId: '../../etc/passwd',
      }),
    ).rejects.toThrow(/Invalid order ID/);
  });

  it('enforces Feishu official webhook whitelist and signs payloads with secret', async () => {
    await expect(
      sendFeishuWebhookMessage(
        { webhookUrl: 'https://evil.example.com/open-apis/bot/v2/hook/123' },
        'hello',
      ),
    ).rejects.toThrow(/Blocked untrusted Feishu/);

    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push({
        url: String(url),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ code: 0 }), { status: 200 });
    });

    const sent = await sendFeishuWebhookMessage(
      {
        webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc-123',
        secret: 'feishu-secret-xyz',
      },
      '[New Order] #11111111',
      mockFetch as unknown as typeof fetch,
    );
    expect(sent).toBe(true);
    expect(calls).toHaveLength(1);
    const payload = calls[0]!.body;
    expect(payload.msg_type).toBe('text');
    expect(payload.sign).toBe(
      signFeishuTimestamp(String(payload.timestamp), 'feishu-secret-xyz'),
    );
  });

  it('archives orders idempotently to Google Drive REST v3 using create and patch flows', async () => {
    const now = new Date('2026-12-17T10:00:00.000Z');
    const database = {
      select: vi.fn().mockImplementation(() => ({
        from: (table: unknown) => {
          if (table === orders) {
            return createChain([
              {
                ...baseSnapshot,
                id: baseSnapshot.orderId,
                createdAt: now,
                updatedAt: now,
              },
            ]);
          }
          if (table === orderItems) {
            return createChain(baseSnapshot.items);
          }
          return createChain([]);
        },
      })),
    } as unknown as Database;

    let existingFileId: string | null = null;
    const gdriveCalls: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      gdriveCalls.push(`${method} ${url}`);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'gdrive-token' }), {
          status: 200,
        });
      }
      if (decodeURIComponent(url).includes("mimeType='application/vnd.google-apps.folder'")) {
        return new Response(JSON.stringify({ files: [{ id: 'month-folder-1' }] }), {
          status: 200,
        });
      }
      if (url.startsWith('https://www.googleapis.com/drive/v3/files?q=')) {
        return new Response(
          JSON.stringify({
            files: existingFileId ? [{ id: existingFileId }] : [],
          }),
          { status: 200 },
        );
      }
      if (
        method === 'POST' &&
        url.includes('uploadType=multipart')
      ) {
        existingFileId = 'file-999';
        return new Response(JSON.stringify({ id: 'file-999' }), {
          status: 200,
        });
      }
      if (
        method === 'PATCH' &&
        url.includes('/upload/drive/v3/files/file-999')
      ) {
        return new Response(JSON.stringify({ id: 'file-999' }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const task: TaskRecord = {
      id: 'task-1',
      organizationId: baseSnapshot.organizationId,
      kind: 'report',
      payload: { task: 'order-gdrive-archive', orderId: baseSnapshot.orderId },
      idempotencyKey: 'k1',
      status: 'running',
      attempts: 1,
      maxAttempts: 5,
      availableAt: now.toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      leaseToken: 'lease-1',
    };
    const config = {
      folderId: 'root-folder-1',
      oauthClientId: 'cid',
      oauthClientSecret: 'csec',
      oauthRefreshToken: 'rtok',
    };

    await runOrderGdriveArchiveTask({
      database,
      task,
      config,
      assertLease: async () => undefined,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(gdriveCalls.some((entry) => entry.includes('uploadType=multipart'))).toBe(
      true,
    );

    await runOrderGdriveArchiveTask({
      database,
      task,
      config,
      assertLease: async () => undefined,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(
      gdriveCalls.some((entry) => entry.startsWith('PATCH https://www.googleapis.com/upload/drive/v3/files/file-999')),
    ).toBe(true);
  });

  it('rejects service account keys with non-Google token_uri without calling fetch', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const saJson = JSON.stringify({
      client_email: 'archive@example.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      token_uri: 'https://evil.example.test/oauth/token',
    });
    const fetchMock = vi.fn<typeof fetch>();

    await expect(
      getGoogleDriveAccessToken(
        {
          folderId: 'root-folder-1',
          serviceAccountJsonBase64: Buffer.from(saJson, 'utf8').toString('base64'),
        },
        fetchMock,
      ),
    ).rejects.toThrow('Invalid Google Service Account token_uri');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends buyer-only email receipt only when emailReceipt flag and buyer email are present', async () => {
    expect(extractBuyerEmail('buyer@client.example.org')).toBe(
      'buyer@client.example.org',
    );
    expect(extractBuyerEmail('WhatsApp: +61400000000')).toBeNull();
    expect(extractBuyerEmail('a@b.com\r\nBcc: evil@x.com')).toBeNull();

    const now = new Date('2026-12-17T10:00:00.000Z');
    let emailReceiptFlag = false;
    let buyerContact = 'buyer@client.example.org';

    const database = {
      select: vi.fn().mockImplementation((projection?: Record<string, unknown>) => {
        const keys = projection ? Object.keys(projection) : [];
        return {
          from: (table: unknown) => {
            if (table === orders) {
              return createChain([
                {
                  ...baseSnapshot,
                  id: baseSnapshot.orderId,
                  contact: buyerContact,
                  createdAt: now,
                  updatedAt: now,
                },
              ]);
            }
            if (table === orderItems) {
              return createChain(baseSnapshot.items);
            }
            if (table === storeSettings) {
              if (keys.length === 1 && keys[0] === 'value') {
                return createChain([
                  { value: { emailReceipt: emailReceiptFlag } },
                ]);
              }
              return createChain([
                { key: 'storeName', value: 'Studio Archive' },
                { key: 'legalContactEmail', value: 'seller@studio.example.org' },
                {
                  key: 'socialLinks',
                  value: [{ platform: 'WhatsApp', handleOrUrl: '+61400000000' }],
                },
              ]);
            }
            return createChain([]);
          },
        };
      }),
    } as unknown as Database;

    const smtpConfig = {
      host: 'smtp.example.org',
      port: 587,
      secure: false,
      user: 'mailer',
      pass: 'secret',
      from: 'orders@studio.example.org',
    };
    const sentMails: Array<{ to: string; subject: string; text: string }> = [];
    const sendMailImpl = vi.fn(async (_cfg, mail: { to: string; subject: string; text: string }) => {
      sentMails.push(mail);
    });
    const task: TaskRecord = {
      id: 'task-2',
      organizationId: baseSnapshot.organizationId,
      kind: 'report',
      payload: { task: 'order-receipt-email', orderId: baseSnapshot.orderId },
      idempotencyKey: 'k2',
      status: 'running',
      attempts: 1,
      maxAttempts: 5,
      availableAt: now.toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      leaseToken: 'lease-2',
    };

    // 开关关闭时不发信
    await runOrderReceiptEmailTask({
      database,
      task,
      smtpConfig,
      assertLease: async () => undefined,
      sendMailImpl: sendMailImpl as never,
    });
    expect(sentMails).toHaveLength(0);

    // 开关开启且联系方式非邮箱时不发信
    emailReceiptFlag = true;
    buyerContact = '+61400000001';
    await runOrderReceiptEmailTask({
      database,
      task,
      smtpConfig,
      assertLease: async () => undefined,
      sendMailImpl: sendMailImpl as never,
    });
    expect(sentMails).toHaveLength(0);

    // 开关开启且买家留邮箱时：仅发往买家邮箱，正文包含订单快照与卖家离线联系方式
    buyerContact = 'buyer@client.example.org';
    await runOrderReceiptEmailTask({
      database,
      task,
      smtpConfig,
      assertLease: async () => undefined,
      sendMailImpl: sendMailImpl as never,
    });
    expect(sentMails).toHaveLength(1);
    expect(sentMails[0]!.to).toBe('buyer@client.example.org');
    expect(sentMails[0]!.text).toContain('Silk Jacket');
    expect(sentMails[0]!.text).toContain('USD 100.00');
    expect(sentMails[0]!.text).toContain('seller@studio.example.org');
    expect(sentMails[0]!.text).toContain('WhatsApp: +61400000000');
  });

  it('formats minor currency amounts dynamically using Intl.NumberFormat ISO 4217 decimal rules', () => {
    expect(formatMinorCurrencyAmount(1500, 'JPY')).toBe('JPY 1500');
    expect(formatMinorCurrencyAmount(12345, 'AUD')).toBe('AUD 123.45');
    expect(formatMinorCurrencyAmount(12345, 'KWD')).toBe('KWD 12.345');
    expect(formatMinorCurrencyAmount(5000, 'BHD')).toBe('BHD 5.000');
  });
});
