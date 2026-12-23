import net from 'node:net';
import tls from 'node:tls';

import { resolveSocialContactAction, socialLinksSchema } from '@album-commerce/contracts';
import { eq } from 'drizzle-orm';

import { storeSettings } from '../db/schema.js';
import type { Database } from '../infra/database.js';
import type { TaskQueue, TaskRecord } from '../infra/task-queue.js';
import { buildOrderArchiveSnapshot } from './order-archive.js';
import { isFeatureEnabled } from './settings.js';

const SIMPLE_EMAIL_RE = /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/;

export interface SmtpReceiptConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}

/** 依据 Intl.NumberFormat ISO 4217 币种小数规则格式化最小货币单位金额（支持 0/2/3 位小数币种）。 */
export function formatMinorCurrencyAmount(
  amountMinor: number,
  currency: string,
): string {
  const code = currency.trim().toUpperCase();
  let digits = 2;
  try {
    const resolved = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
    }).resolvedOptions().maximumFractionDigits;
    if (typeof resolved === 'number' && Number.isFinite(resolved) && resolved >= 0) {
      digits = resolved;
    }
  } catch {
    digits = 2;
  }
  const divisor = 10 ** digits;
  const major = amountMinor / divisor;
  return `${code} ${major.toFixed(digits)}`;
}

/** 解析邮箱地址（仅识别合法单行邮箱，防止 SMTP 头注入）。 */
export function extractBuyerEmail(contact: string): string | null {
  const trimmed = contact.trim();
  if (
    !trimmed ||
    trimmed.length > 160 ||
    /[\r\n<>]/.test(trimmed) ||
    !SIMPLE_EMAIL_RE.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function encodeSmtpHeaderWord(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function wrapBase64Lines(base64: string): string {
  return base64.replace(/.{1,76}/g, '$&\r\n').replace(/\r\n$/, '');
}

/** 零第三方依赖原生 SMTP 客户端：支持 465 隐式 TLS 与 587 STARTTLS，严禁凭据入日志。 */
export async function sendSmtpEmail(
  config: SmtpReceiptConfig,
  mail: { to: string; subject: string; text: string },
): Promise<void> {
  const fromEmail = extractBuyerEmail(config.from) ?? config.from.trim();
  const toEmail = extractBuyerEmail(mail.to);
  if (!toEmail) throw new Error('Invalid recipient email address');
  if (/[\r\n]/.test(config.from) || /[\r\n]/.test(mail.subject)) {
    throw new Error('Header injection detected');
  }

  let socket: net.Socket | tls.TLSSocket = config.secure
    ? tls.connect({ host: config.host, port: config.port, servername: config.host })
    : net.connect({ host: config.host, port: config.port });

  let lineBuffer = '';
  let closed = false;
  const waiters: Array<{
    resolve: (line: string) => void;
    reject: (err: Error) => void;
  }> = [];
  const queuedLines: string[] = [];

  const attachSocketListeners = (activeSocket: net.Socket | tls.TLSSocket) => {
    activeSocket.setEncoding('utf8');
    activeSocket.setTimeout(15_000, () => {
      activeSocket.destroy(new Error('SMTP socket timeout'));
    });
    activeSocket.on('data', (chunk: string) => {
      lineBuffer += chunk;
      let idx: number;
      while ((idx = lineBuffer.indexOf('\n')) !== -1) {
        const line = lineBuffer.slice(0, idx).replace(/\r$/, '');
        lineBuffer = lineBuffer.slice(idx + 1);
        const waiter = waiters.shift();
        if (waiter) waiter.resolve(line);
        else queuedLines.push(line);
      }
    });
    activeSocket.on('error', (err) => {
      closed = true;
      while (waiters.length) {
        waiters.shift()?.reject(err);
      }
    });
    activeSocket.on('close', () => {
      closed = true;
      while (waiters.length) {
        waiters.shift()?.reject(new Error('SMTP connection closed'));
      }
    });
  };

  const nextLine = (): Promise<string> => {
    if (queuedLines.length > 0) return Promise.resolve(queuedLines.shift()!);
    if (closed) return Promise.reject(new Error('SMTP connection closed'));
    return new Promise((resolve, reject) => {
      waiters.push({ resolve, reject });
    });
  };

  const readReply = async (): Promise<{ code: number; lines: string[] }> => {
    const lines: string[] = [];
    while (true) {
      const line = await nextLine();
      lines.push(line);
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        return { code: Number(line.slice(0, 3)), lines };
      }
      if (!/^\d{3}-/.test(line)) {
        throw new Error(`Malformed SMTP response: ${line}`);
      }
    }
  };

  const sendCommand = async (
    cmd: string,
    expectedCodes: number[],
  ): Promise<{ code: number; lines: string[] }> => {
    await new Promise<void>((resolve, reject) => {
      socket.write(`${cmd}\r\n`, (err) => (err ? reject(err) : resolve()));
    });
    const res = await readReply();
    if (!expectedCodes.includes(res.code)) {
      throw new Error(`SMTP command failed with status ${res.code}`);
    }
    return res;
  };

  attachSocketListeners(socket);

  try {
    const greeting = await readReply();
    if (greeting.code !== 220) {
      throw new Error(`Unexpected SMTP greeting ${greeting.code}`);
    }
    let ehlo = await sendCommand('EHLO album-commerce.local', [250]);
    if (
      !config.secure &&
      ehlo.lines.some((line) => line.toUpperCase().includes('STARTTLS'))
    ) {
      await sendCommand('STARTTLS', [220]);
      socket.removeAllListeners('data');
      socket.removeAllListeners('error');
      socket.removeAllListeners('close');
      const upgraded = tls.connect({
        socket,
        servername: config.host,
      });
      await new Promise<void>((resolve, reject) => {
        upgraded.once('secureConnect', resolve);
        upgraded.once('error', reject);
      });
      socket = upgraded;
      lineBuffer = '';
      queuedLines.length = 0;
      attachSocketListeners(socket);
      ehlo = await sendCommand('EHLO album-commerce.local', [250]);
    }
    const authLine = ehlo.lines
      .find((line) => line.toUpperCase().includes('AUTH'))
      ?.toUpperCase();
    if (authLine && authLine.includes('LOGIN') && !authLine.includes('PLAIN')) {
      await sendCommand('AUTH LOGIN', [334]);
      await sendCommand(
        Buffer.from(config.user, 'utf8').toString('base64'),
        [334],
      );
      await sendCommand(
        Buffer.from(config.pass, 'utf8').toString('base64'),
        [235],
      );
    } else {
      const plainToken = Buffer.from(
        `\u0000${config.user}\u0000${config.pass}`,
        'utf8',
      ).toString('base64');
      await sendCommand(`AUTH PLAIN ${plainToken}`, [235]);
    }

    const fromMatch = /<([^<>]+)>/.exec(fromEmail);
    const envelopeFrom = fromMatch ? fromMatch[1] : fromEmail;
    await sendCommand(`MAIL FROM:<${envelopeFrom}>`, [250]);
    await sendCommand(`RCPT TO:<${toEmail}>`, [250, 251]);
    await sendCommand('DATA', [354]);

    const bodyBase64 = wrapBase64Lines(
      Buffer.from(mail.text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64'),
    );
    const rawMessage = [
      `From: ${config.from.trim()}`,
      `To: <${toEmail}>`,
      `Subject: ${encodeSmtpHeaderWord(mail.subject)}`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      bodyBase64,
      '.',
    ].join('\r\n');
    await sendCommand(rawMessage, [250]);
    await sendCommand('QUIT', [221]).catch(() => undefined);
  } finally {
    socket.destroy();
  }
}

export async function enqueueOrderReceiptEmail(
  taskQueue: TaskQueue | undefined,
  organizationId: string,
  orderId: string,
): Promise<void> {
  if (!taskQueue) return;
  await taskQueue.enqueue({
    organizationId,
    kind: 'report',
    payload: {
      task: 'order-receipt-email',
      orderId,
    },
    idempotencyKey: `order-receipt-email:${orderId}`,
    maxAttempts: 5,
  });
}

/** 买家专属 Email 订单灾备回执（仅发往买家填写邮箱，附卖家离线多渠道联系方式，绝不发往商家）。 */
export async function runOrderReceiptEmailTask(options: {
  database: Database;
  task: TaskRecord;
  smtpConfig?: SmtpReceiptConfig;
  storeNameFallback?: string;
  assertLease: () => Promise<void>;
  sendMailImpl?: typeof sendSmtpEmail;
}): Promise<void> {
  await options.assertLease();
  if (!options.smtpConfig) return;
  const orderId =
    typeof options.task.payload.orderId === 'string'
      ? options.task.payload.orderId
      : '';
  const snapshot = await buildOrderArchiveSnapshot(options.database, orderId);
  if (!snapshot) return;
  if (
    !(await isFeatureEnabled(
      options.database,
      snapshot.organizationId,
      'emailReceipt',
    ))
  ) {
    return;
  }
  const buyerEmail = extractBuyerEmail(snapshot.contact);
  if (!buyerEmail) return;

  const settingRows = await options.database
    .select({ key: storeSettings.key, value: storeSettings.value })
    .from(storeSettings)
    .where(eq(storeSettings.organizationId, snapshot.organizationId));
  const settingsMap = Object.fromEntries(
    settingRows.map((row) => [row.key, row.value]),
  );
  const storeName =
    typeof settingsMap.storeName === 'string' && settingsMap.storeName.trim()
      ? settingsMap.storeName.trim()
      : options.storeNameFallback?.trim() || 'Album Store';
  const legalContactEmail =
    typeof settingsMap.legalContactEmail === 'string'
      ? settingsMap.legalContactEmail.trim()
      : '';
  const parsedSocial = socialLinksSchema.safeParse(settingsMap.socialLinks);
  const contactLines: string[] = [];
  if (legalContactEmail) {
    contactLines.push(`- Email: ${legalContactEmail}`);
  }
  if (parsedSocial.success) {
    for (const item of parsedSocial.data) {
      const action = resolveSocialContactAction(item);
      contactLines.push(
        `- ${item.platform}: ${item.handleOrUrl}${action?.mode === 'url' ? ` (${action.url})` : ''}`,
      );
    }
  }

  const itemLines = snapshot.items.map((item, idx) => {
    const variantLabel = item.variantName ? ` (${item.variantName})` : '';
    return `${idx + 1}. ${item.productName}${variantLabel} x ${item.quantity} = ${formatMinorCurrencyAmount(item.lineTotalAmount, item.currency)}`;
  });

  const text = [
    `${storeName} - Order Backup Receipt`,
    '',
    `Order ID: ${snapshot.orderId}`,
    `Created At: ${snapshot.createdAt}`,
    `Subtotal: ${formatMinorCurrencyAmount(snapshot.subtotalAmount, snapshot.currency)}`,
    ...(snapshot.discountAmount > 0
      ? [
          `Discount${snapshot.couponCode ? ` (${snapshot.couponCode})` : ''}: -${formatMinorCurrencyAmount(snapshot.discountAmount, snapshot.currency)}`,
        ]
      : []),
    `Total: ${formatMinorCurrencyAmount(snapshot.totalAmount, snapshot.currency)}`,
    '',
    'Items:',
    ...itemLines,
    '',
    'Seller Offline Contacts:',
    ...(contactLines.length > 0 ? contactLines : [`- Store: ${storeName}`]),
  ].join('\n');

  const sender = options.sendMailImpl ?? sendSmtpEmail;
  await sender(options.smtpConfig, {
    to: buyerEmail,
    subject: `[${storeName}] Order Receipt ${snapshot.orderId.slice(0, 8)}`,
    text,
  });
}
