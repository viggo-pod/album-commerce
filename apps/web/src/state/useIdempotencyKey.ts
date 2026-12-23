import { useCallback, useRef } from 'react';
import { createIdempotencyKey } from '../lib/api-client.js';

/**
 * 按当前提交载荷生成并复用单次表单提交的幂等键：
 * 载荷不变的重试复用同一 Key，参数变更自动轮换新 Key，成功提交后调用 reset 清除。
 */
export function usePayloadIdempotencyKey() {
  const entryRef = useRef<{ signature: string; key: string } | null>(null);

  const getKey = useCallback((payload: unknown): string => {
    const signature = JSON.stringify(payload ?? null);
    if (entryRef.current?.signature === signature) {
      return entryRef.current.key;
    }
    const key = createIdempotencyKey();
    entryRef.current = { signature, key };
    return key;
  }, []);

  const reset = useCallback(() => {
    entryRef.current = null;
  }, []);

  return { getKey, reset };
}
