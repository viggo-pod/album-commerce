import { describe, expect, it } from 'vitest';

import {
  assertProductionApiCredentials,
  isAllowedFeishuWebhookUrl,
  isCloudflarePurgeConfigured,
  isEmailReceiptConfigured,
  isFeishuWebhookConfigured,
  isGdriveOrderArchiveConfigured,
  isR2PublicWorkerConfigured,
  parseEnvironment,
} from './index.js';

const validEnvironment = {
  NODE_ENV: 'test',
  APP_ORIGIN: 'http://localhost:5173',
  PUBLIC_BASE_URL: 'http://localhost:5173',
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  DATABASE_URL: 'postgres://app:app@localhost:5432/album_commerce',
  SESSION_SECRET: 'a-secure-session-secret-with-32-bytes',
  COOKIE_SECURE: 'false',
  MEDIA_ROOT: './data/media',
  MAX_UPLOAD_BYTES: '20971520',
  TASK_LEASE_MS: '30000',
  STORE_NAME: 'My Store',
  LOG_LEVEL: 'info',
};

describe('parseEnvironment', () => {
  it('parses a valid environment', () => {
    const environment = parseEnvironment(validEnvironment);

    expect(environment.API_PORT).toBe(3000);
    expect(environment.COOKIE_SECURE).toBe(false);
    expect(environment.TASK_LEASE_MS).toBe(30_000);
  });

  it('rejects a short session secret', () => {
    expect(() =>
      parseEnvironment({ ...validEnvironment, SESSION_SECRET: 'too-short' }),
    ).toThrow();
  });

  it('requires paired Stripe checkout and webhook secrets', () => {
    expect(() =>
      parseEnvironment({ ...validEnvironment, STRIPE_SECRET_KEY: 'sk_test_x' }),
    ).toThrow();
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        STRIPE_SECRET_KEY: 'sk_test_x',
        STRIPE_WEBHOOK_SECRET: 'whsec_test_x',
      }),
    ).not.toThrow();
  });

  it('requires complete credentials when S3 storage is selected', () => {
    expect(
      parseEnvironment({ ...validEnvironment, STORAGE_DRIVER: 'local' })
        .STORAGE_DRIVER,
    ).toBe('local');
    expect(() =>
      parseEnvironment({ ...validEnvironment, STORAGE_DRIVER: 's3' }),
    ).toThrow(/S3 storage requires/);
    expect(
      parseEnvironment({
        ...validEnvironment,
        S3_ACCESS_KEY_ID: 'access',
        S3_BUCKET: 'album',
        S3_SECRET_ACCESS_KEY: 'secret',
        STORAGE_DRIVER: 's3',
      }).STORAGE_DRIVER,
    ).toBe('s3');
  });

  it('allows S3/R2 storage in production and validates Worker origin, Purge pairing, and presigned TTL', () => {
    const prodEnv = parseEnvironment({
      ...validEnvironment,
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://shop.store.org',
      PUBLIC_BASE_URL: 'https://shop.store.org',
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: 'https://account123.r2.cloudflarestorage.com',
      S3_REGION: 'auto',
      S3_BUCKET: 'album-private',
      S3_ACCESS_KEY_ID: 'access',
      S3_SECRET_ACCESS_KEY: 'secret',
      R2_PUBLIC_WORKER_ORIGIN: 'https://media.store.org',
      CLOUDFLARE_ZONE_ID: 'zone-123',
      CLOUDFLARE_PURGE_TOKEN: 'purge-token-123',
    });
    expect(prodEnv.STORAGE_DRIVER).toBe('s3');
    expect(prodEnv.R2_PRESIGNED_URL_TTL_SECONDS).toBe(120);
    expect(isCloudflarePurgeConfigured(prodEnv)).toBe(true);
    expect(isR2PublicWorkerConfigured(prodEnv)).toBe(true);

    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        CLOUDFLARE_ZONE_ID: 'zone-123',
      }),
    ).toThrow(/CLOUDFLARE_ZONE_ID and CLOUDFLARE_PURGE_TOKEN/);

    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://shop.store.org',
        PUBLIC_BASE_URL: 'https://shop.store.org',
        R2_PUBLIC_WORKER_ORIGIN: 'http://media.store.org',
      }),
    ).toThrow(/Production R2_PUBLIC_WORKER_ORIGIN/);

    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://shop.store.org',
        PUBLIC_BASE_URL: 'https://shop.store.org',
        STORAGE_DRIVER: 's3',
        S3_ENDPOINT: 'http://127.0.0.1:9000',
        S3_BUCKET: 'album-private',
        S3_ACCESS_KEY_ID: 'access',
        S3_SECRET_ACCESS_KEY: 'secret',
      }),
    ).toThrow(/Production S3_ENDPOINT/);

    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        R2_PRESIGNED_URL_TTL_SECONDS: '30',
      }),
    ).toThrow();
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        R2_PRESIGNED_URL_TTL_SECONDS: '300',
      }),
    ).toThrow();
  });

  it('rejects localhost, loopback, local, and example values in production environment', () => {
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
      }),
    ).toThrow(/Production APP_ORIGIN/);
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://shop.store.org',
        PUBLIC_BASE_URL: 'https://example.com',
      }),
    ).toThrow(/Production PUBLIC_BASE_URL/);
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://shop.store.org',
        PUBLIC_BASE_URL: 'https://shop.store.org',
        VAPID_PUBLIC_KEY: 'public',
        VAPID_PRIVATE_KEY: 'private',
        VAPID_SUBJECT: 'mailto:admin@album-store.local',
        PUSH_SUBSCRIPTION_ENCRYPTION_KEY: 'A'.repeat(43),
      }),
    ).toThrow(/Production VAPID_SUBJECT/);
    expect(() =>
      assertProductionApiCredentials({
        ADMIN_EMAIL: 'admin@album-store.local',
        ADMIN_PASSWORD: 'strong-password-1234',
        ADMIN_ENTRY_CODE: 'Adm123',
      }),
    ).toThrow(/ADMIN_EMAIL/);
    expect(() =>
      assertProductionApiCredentials({
        ADMIN_EMAIL: 'owner@store.org',
        ADMIN_PASSWORD: 'strong-password-1234',
        ADMIN_ENTRY_CODE: 'Adm123',
      }),
    ).not.toThrow();
  });

  it('rejects a task lease that is too short for a worker heartbeat', () => {
    expect(() =>
      parseEnvironment({ ...validEnvironment, TASK_LEASE_MS: '99' }),
    ).toThrow();
  });

  it('requires all Web Push credentials together', () => {
    expect(() =>
      parseEnvironment({ ...validEnvironment, VAPID_PUBLIC_KEY: 'public' }),
    ).toThrow(/must be configured together/);

    const environment = parseEnvironment({
      ...validEnvironment,
      VAPID_PUBLIC_KEY: 'public',
      VAPID_PRIVATE_KEY: 'private',
      VAPID_SUBJECT: 'mailto:push@example.test',
      PUSH_SUBSCRIPTION_ENCRYPTION_KEY: 'A'.repeat(43),
    });
    expect(environment.VAPID_SUBJECT).toBe('mailto:push@example.test');
  });

  it('requires secure translation provider configuration in production', () => {
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        TRANSLATION_API_REGION: 'australiaeast',
      }),
    ).toThrow(/requires TRANSLATION_API_KEY/);
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://shop.store.org',
        PUBLIC_BASE_URL: 'https://shop.store.org',
        TRANSLATION_API_URL: 'http://translate.example.test/translate',
      }),
    ).toThrow(/translation provider must use HTTPS/);
    expect(
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://shop.store.org',
        PUBLIC_BASE_URL: 'https://shop.store.org',
        TRANSLATION_API_KEY: 'provider-secret',
        TRANSLATION_API_REGION: 'australiaeast',
      }).TRANSLATION_API_REGION,
    ).toBe('australiaeast');
    expect(
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://shop.store.org',
        PUBLIC_BASE_URL: 'https://shop.store.org',
        TRANSLATION_API_URL: 'https://api.cognitive.microsofttranslator.com/translate',
        TRANSLATION_API_KEY: 'provider-secret',
      }).TRANSLATION_API_URL,
    ).toBe('https://api.cognitive.microsofttranslator.com/translate');
  });

  it('reports invalid VAPID_SUBJECT URL via Zod issue instead of throwing TypeError', () => {
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://shop.store.org',
        PUBLIC_BASE_URL: 'https://shop.store.org',
        VAPID_PUBLIC_KEY: 'public',
        VAPID_PRIVATE_KEY: 'private',
        VAPID_SUBJECT: 'https://[invalid-host',
        PUSH_SUBSCRIPTION_ENCRYPTION_KEY: 'A'.repeat(43),
      }),
    ).toThrow(/Invalid VAPID_SUBJECT URL/);
  });

  it('validates Feishu webhook whitelist, SMTP email receipt, Google Drive archive, and local order archive dir', () => {
    expect(
      isAllowedFeishuWebhookUrl('https://open.feishu.cn/open-apis/bot/v2/hook/abc123'),
    ).toBe(true);
    expect(
      isAllowedFeishuWebhookUrl('https://open.larksuite.com/open-apis/bot/v2/hook/abc123'),
    ).toBe(true);
    expect(
      isAllowedFeishuWebhookUrl('https://evil.example.com/open-apis/bot/v2/hook/abc123'),
    ).toBe(false);

    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        FEISHU_WEBHOOK_URL: 'https://evil.example.com/hook',
      }),
    ).toThrow(/official Feishu/);

    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        FEISHU_WEBHOOK_SECRET: 'sec-123',
      }),
    ).toThrow(/FEISHU_WEBHOOK_SECRET requires/);

    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        EMAIL_RECEIPT_ENABLED: 'true',
      }),
    ).toThrow(/EMAIL_RECEIPT_ENABLED requires/);

    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        GDRIVE_ORDER_ARCHIVE_ENABLED: 'true',
      }),
    ).toThrow(/GDRIVE_ORDER_ARCHIVE_ENABLED requires/);

    const env = parseEnvironment({
      ...validEnvironment,
      FEISHU_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
      FEISHU_WEBHOOK_SECRET: 'sec-123',
      EMAIL_RECEIPT_ENABLED: 'true',
      SMTP_HOST: 'smtp.example.org',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
      SMTP_USER: 'mailer',
      SMTP_PASS: 'secret',
      SMTP_FROM: 'orders@store.org',
      ORDER_ARCHIVE_DIR: '/data/orders',
      GDRIVE_ORDER_ARCHIVE_ENABLED: 'true',
      GDRIVE_FOLDER_ID: 'folder-1',
      GDRIVE_SERVICE_ACCOUNT_JSON_BASE64: 'eyJ0eXBlIjoic2VydmljZV9hY2NvdW50In0=',
    });
    expect(isFeishuWebhookConfigured(env)).toBe(true);
    expect(isEmailReceiptConfigured(env)).toBe(true);
    expect(isGdriveOrderArchiveConfigured(env)).toBe(true);
    expect(env.ORDER_ARCHIVE_DIR).toBe('/data/orders');
    expect(env.SMTP_PORT).toBe(465);
    expect(env.SMTP_SECURE).toBe(true);
  });
});
