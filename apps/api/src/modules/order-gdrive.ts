import { createSign, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import type { Database } from '../infra/database.js';
import type { TaskQueue, TaskRecord } from '../infra/task-queue.js';
import { buildOrderArchiveSnapshot } from './order-archive.js';

export interface GdriveArchiveConfig {
  folderId: string;
  serviceAccountJsonBase64?: string;
  serviceAccountKeyFile?: string;
  oauthClientId?: string;
  oauthClientSecret?: string;
  oauthRefreshToken?: string;
}

const GOOGLE_OAUTH_TOKEN_URI = 'https://oauth2.googleapis.com/token';

function encodeBase64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/** 从 Service Account（Base64 JSON 或只读密钥文件）或 OAuth2 Refresh Token 换取 Google Drive Access Token。 */
export async function getGoogleDriveAccessToken(
  config: GdriveArchiveConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (
    config.serviceAccountJsonBase64 ||
    config.serviceAccountKeyFile
  ) {
    const rawJson = config.serviceAccountJsonBase64
      ? Buffer.from(config.serviceAccountJsonBase64, 'base64').toString('utf8')
      : await readFile(config.serviceAccountKeyFile!, 'utf8');
    const sa = JSON.parse(rawJson) as {
      client_email?: string;
      private_key?: string;
      token_uri?: string;
    };
    if (!sa.client_email || !sa.private_key) {
      throw new Error('Invalid Google Service Account key payload');
    }
    // 仅允许 Google 官方 OAuth token 端点，防止恶意 Service Account JSON 引发 SSRF 与 JWT 泄露
    const tokenUri = GOOGLE_OAUTH_TOKEN_URI;
    if (sa.token_uri && sa.token_uri !== tokenUri) {
      throw new Error('Invalid Google Service Account token_uri');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const header = encodeBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = encodeBase64Url(
      JSON.stringify({
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/drive.file',
        aud: tokenUri,
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    );
    const unsigned = `${header}.${claims}`;
    const signer = createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    const signature = encodeBase64Url(signer.sign(sa.private_key));
    const response = await fetchImpl(tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${signature}`,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Google OAuth token exchange failed (${response.status})`);
    }
    const data = (await response.json()) as { access_token?: string };
    if (!data.access_token) {
      throw new Error('Google OAuth response missing access_token');
    }
    return data.access_token;
  }

  if (
    config.oauthClientId &&
    config.oauthClientSecret &&
    config.oauthRefreshToken
  ) {
    const response = await fetchImpl(GOOGLE_OAUTH_TOKEN_URI, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.oauthClientId,
        client_secret: config.oauthClientSecret,
        refresh_token: config.oauthRefreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Google OAuth refresh failed (${response.status})`);
    }
    const data = (await response.json()) as { access_token?: string };
    if (!data.access_token) {
      throw new Error('Google OAuth refresh missing access_token');
    }
    return data.access_token;
  }

  throw new Error('Google Drive credentials are not configured');
}

async function ensureGdriveSubfolder(
  accessToken: string,
  parentFolderId: string,
  folderName: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const safeParent = parentFolderId.replace(/'/g, "\\'");
  const safeName = folderName.replace(/'/g, "\\'");
  const query = `name='${safeName}' and '${safeParent}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const listRes = await fetchImpl(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id,name)&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!listRes.ok) {
    throw new Error(`Google Drive folder lookup failed (${listRes.status})`);
  }
  const listed = (await listRes.json()) as { files?: Array<{ id?: string }> };
  if (listed.files?.[0]?.id) return listed.files[0].id;

  const createRes = await fetchImpl(
    'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id',
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentFolderId],
      }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!createRes.ok) {
    throw new Error(`Google Drive folder creation failed (${createRes.status})`);
  }
  const created = (await createRes.json()) as { id?: string };
  if (!created.id) throw new Error('Google Drive folder creation missing id');
  return created.id;
}

export async function enqueueOrderGdriveArchive(
  taskQueue: TaskQueue | undefined,
  organizationId: string,
  orderId: string,
  versionTag: string,
): Promise<void> {
  if (!taskQueue) return;
  await taskQueue.enqueue({
    organizationId,
    kind: 'report',
    payload: {
      task: 'order-gdrive-archive',
      orderId,
      versionTag,
    },
    idempotencyKey: `order-gdrive-archive:${orderId}:${versionTag}`,
    maxAttempts: 5,
  });
}

/** 按 YYYY-MM/<orderId>.json 幂等写入或更新 Google 云盘订单归档（Node 原生 fetch + crypto）。 */
export async function runOrderGdriveArchiveTask(options: {
  database: Database;
  task: TaskRecord;
  config?: GdriveArchiveConfig;
  assertLease: () => Promise<void>;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  await options.assertLease();
  if (!options.config?.folderId) return;
  const orderId =
    typeof options.task.payload.orderId === 'string'
      ? options.task.payload.orderId
      : '';
  const snapshot = await buildOrderArchiveSnapshot(options.database, orderId);
  if (!snapshot) return;

  const fetchImpl = options.fetchImpl ?? fetch;
  const accessToken = await getGoogleDriveAccessToken(options.config, fetchImpl);
  const monthKey = snapshot.createdAt.slice(0, 7);
  const monthFolderId = await ensureGdriveSubfolder(
    accessToken,
    options.config.folderId,
    monthKey,
    fetchImpl,
  );
  const fileName = `${snapshot.orderId}.json`;
  const searchQuery = `name='${fileName}' and '${monthFolderId}' in parents and trashed=false`;
  const searchRes = await fetchImpl(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(searchQuery)}&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!searchRes.ok) {
    throw new Error(`Google Drive file search failed (${searchRes.status})`);
  }
  const existing = (await searchRes.json()) as {
    files?: Array<{ id?: string }>;
  };
  const jsonContent = `${JSON.stringify(snapshot, null, 2)}\n`;
  const existingFileId = existing.files?.[0]?.id;

  if (existingFileId) {
    const updateRes = await fetchImpl(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=media&supportsAllDrives=true`,
      {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json; charset=UTF-8',
        },
        body: jsonContent,
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!updateRes.ok) {
      throw new Error(`Google Drive file update failed (${updateRes.status})`);
    }
    return;
  }

  const boundary = `ac_gdrive_${randomUUID()}`;
  const multipartBody = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify({
      name: fileName,
      parents: [monthFolderId],
      mimeType: 'application/json',
    }),
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    jsonContent,
    `--${boundary}--`,
  ].join('\r\n');

  const uploadRes = await fetchImpl(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id',
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!uploadRes.ok) {
    throw new Error(`Google Drive file create failed (${uploadRes.status})`);
  }
}
