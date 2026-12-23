import { createHmac } from 'node:crypto';

import { isAllowedFeishuWebhookUrl } from '@album-commerce/config';

import type { TaskQueue, TaskRecord } from '../infra/task-queue.js';

export interface FeishuWebhookConfig {
  webhookUrl: string;
  secret?: string;
}

export interface FeishuAlertPayload {
  eventType:
    | 'order.created'
    | 'order.paid'
    | 'lead.created'
    | 'comment.pending'
    | 'lifecycle.error';
  entityId: string;
  text: string;
}

/** 飞书自定义机器人签名：HmacSHA256(`${timestamp}\n${secret}`, "") 的 Base64 摘要。 */
export function signFeishuTimestamp(
  timestampSeconds: string,
  secret: string,
): string {
  return createHmac('sha256', `${timestampSeconds}\n${secret}`)
    .update('')
    .digest('base64');
}

/** 通过飞书/Lark 官方 Webhook 发送商家运维或经营告警；仅允许官方 HTTPS 域名。 */
export async function sendFeishuWebhookMessage(
  config: FeishuWebhookConfig | undefined,
  text: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const webhookUrl = config?.webhookUrl?.trim();
  if (!webhookUrl) return false;
  if (!isAllowedFeishuWebhookUrl(webhookUrl)) {
    throw new Error('Blocked untrusted Feishu webhook URL');
  }
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body: Record<string, unknown> = {
    msg_type: 'text',
    content: { text },
  };
  const secret = config?.secret?.trim();
  if (secret) {
    body.timestamp = timestamp;
    body.sign = signFeishuTimestamp(timestamp, secret);
  }
  const response = await fetchImpl(webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Feishu webhook returned HTTP ${response.status}`);
  }
  const rawBody = await response.text().catch(() => '');
  if (rawBody) {
    try {
      const parsed = JSON.parse(rawBody) as {
        code?: number;
        StatusCode?: number;
        msg?: string;
      };
      const code = parsed.code ?? parsed.StatusCode ?? 0;
      if (code !== 0) {
        throw new Error(`Feishu webhook error code ${code}`);
      }
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith('Feishu webhook error code')
      ) {
        throw error;
      }
    }
  }
  return true;
}

/** 将商家端实时提醒入队至持久化异步任务（严禁用于访客互动提醒）。 */
export async function enqueueFeishuAlert(
  taskQueue: TaskQueue | undefined,
  organizationId: string,
  alert: FeishuAlertPayload,
): Promise<void> {
  if (!taskQueue) return;
  await taskQueue.enqueue({
    organizationId,
    kind: 'report',
    payload: {
      task: 'feishu-webhook',
      eventType: alert.eventType,
      entityId: alert.entityId,
      text: alert.text,
    },
    idempotencyKey: `feishu:${alert.eventType}:${alert.entityId}`,
    maxAttempts: 5,
  });
}

export async function runFeishuWebhookTask(options: {
  task: TaskRecord;
  config?: FeishuWebhookConfig;
  assertLease: () => Promise<void>;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  await options.assertLease();
  const text =
    typeof options.task.payload.text === 'string'
      ? options.task.payload.text
      : '';
  if (!text.trim() || !options.config?.webhookUrl) return;
  await sendFeishuWebhookMessage(options.config, text, options.fetchImpl);
}
