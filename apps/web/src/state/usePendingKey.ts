import { useCallback, useRef, useState } from 'react';

/** 管理异步操作按键互斥状态，防止请求未返回前重复点击触发并发提交。 */
export function usePendingKey() {
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const pendingRef = useRef<string | null>(null);

  const run = useCallback(
    async (key: string, action: () => Promise<void>) => {
      if (pendingRef.current === key) return;
      pendingRef.current = key;
      setPendingKey(key);
      try {
        await action();
      } finally {
        pendingRef.current = null;
        setPendingKey(null);
      }
    },
    [],
  );

  return { pendingKey, run };
}
