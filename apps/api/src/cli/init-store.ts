import 'dotenv/config';

import { count } from 'drizzle-orm';

import { organizations } from '../db/schema.js';
import { createDatabaseConnection } from '../infra/database.js';

// 单店初始化脚本：仅在 organizations 表为空时创建默认店铺记录；管理员账号密码由环境变量托管
const databaseUrl = process.env.DATABASE_URL;
const storeName = process.env.STORE_NAME?.trim();

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required');
}
if (!storeName) {
  throw new Error('STORE_NAME is required');
}

const database = createDatabaseConnection(databaseUrl);

try {
  const [countRow] = await database.db
    .select({ total: count() })
    .from(organizations);
  if ((countRow?.total ?? 0) === 0) {
    await database.db.insert(organizations).values({ name: storeName });
  }
  console.log('Store initialized');
} finally {
  await database.close();
}
