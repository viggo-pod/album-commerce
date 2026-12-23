import 'dotenv/config';

import {
  isCloudflarePurgeConfigured,
  isFeishuWebhookConfigured,
  parseEnvironment,
} from '@album-commerce/config';

import { createDatabaseConnection } from '../infra/database.js';
import { createStorageAdapter } from '../infra/storage.js';
import { PostgresTaskQueue } from '../infra/task-queue.js';
import { sendFeishuWebhookMessage } from '../modules/feishu-webhook.js';
import { runLifecycleJob } from '../modules/storage-lifecycle.js';

function readArgument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

if (process.env.S7_LIFECYCLE !== '1') {
  throw new Error('S7_LIFECYCLE=1 is required to run the lifecycle job');
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required');

const execute = process.argv.includes('--execute');
const dryRun = process.argv.includes('--dry-run');
if (execute === dryRun) {
  throw new Error('Specify exactly one of --dry-run or --execute');
}

const nowInput = readArgument('--now');
const now = nowInput ? new Date(nowInput) : undefined;
if (now && Number.isNaN(now.getTime())) throw new Error('--now must be ISO');

const database = createDatabaseConnection(databaseUrl);
const environment = parseEnvironment(process.env);
const storageDriver = environment.STORAGE_DRIVER;
const storageAdapter = createStorageAdapter({
  driver: storageDriver,
  mediaRoot: environment.MEDIA_ROOT,
  s3:
    environment.S3_BUCKET &&
    environment.S3_ACCESS_KEY_ID &&
    environment.S3_SECRET_ACCESS_KEY
      ? {
          accessKeyId: environment.S3_ACCESS_KEY_ID,
          bucket: environment.S3_BUCKET,
          endpoint: environment.S3_ENDPOINT,
          forcePathStyle: environment.S3_FORCE_PATH_STYLE,
          region: environment.S3_REGION,
          secretAccessKey: environment.S3_SECRET_ACCESS_KEY,
        }
      : undefined,
});
const taskQueue = new PostgresTaskQueue(database.db);
try {
  const result = await runLifecycleJob(database.db, {
    storage: storageAdapter,
    taskQueue,
    mediaRoot: environment.MEDIA_ROOT,
    now,
    execute,
    r2PublicWorkerOrigin: environment.R2_PUBLIC_WORKER_ORIGIN,
    publicBaseUrl: environment.PUBLIC_BASE_URL,
    cloudflarePurge: isCloudflarePurgeConfigured(environment)
      ? {
          zoneId: environment.CLOUDFLARE_ZONE_ID!,
          purgeToken: environment.CLOUDFLARE_PURGE_TOKEN!,
        }
      : undefined,
  });
  console.log(JSON.stringify({ execute, ...result }));
} catch (error) {
  if (isFeishuWebhookConfigured(environment)) {
    const errMsg = error instanceof Error ? error.message : 'Lifecycle error';
    await sendFeishuWebhookMessage(
      {
        webhookUrl: environment.FEISHU_WEBHOOK_URL!,
        secret: environment.FEISHU_WEBHOOK_SECRET,
      },
      `[Lifecycle Error] ${errMsg.slice(0, 200)}`,
    ).catch(() => undefined);
  }
  throw error;
} finally {
  await database.close();
}
