import type { ReactNode } from 'react';

import { cn } from '@/lib/utils.js';

export interface StatusBannerProps {
  children: ReactNode;
  variant?: 'status' | 'error';
  className?: string;
}

/** 统一内联状态与错误提示条公共组件。 */
export function StatusBanner({
  children,
  variant = 'status',
  className,
}: StatusBannerProps) {
  const isError = variant === 'error';
  return (
    <p
      className={cn(
        isError
          ? 'm-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive'
          : 'm-0 border-l-2 border-primary bg-secondary/50 px-3.5 py-2 text-xs font-medium text-foreground',
        className,
      )}
      role={isError ? 'alert' : 'status'}
    >
      {children}
    </p>
  );
}
