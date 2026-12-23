import * as React from 'react';

import { cn } from '@/lib/utils.js';

export function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="skeleton"
      className={cn('animate-pulse rounded-[var(--ac-panel-radius)] bg-muted', className)}
      {...props}
    />
  );
}
