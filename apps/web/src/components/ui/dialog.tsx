import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';

import { cn } from '@/lib/utils.js';
import { CloseButton } from './close-button.js';
import { shouldIgnoreOutsideInteraction } from './overlay-utils.js';

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogPortal = DialogPrimitive.Portal;
export const DialogClose = DialogPrimitive.Close;

export const DialogOverlay = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      'fixed inset-0 z-50 bg-[var(--ac-backdrop)] backdrop-blur-[1px]',
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

export interface DialogContentProps
  extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  overlayClassName?: string;
}

const DIALOG_OUTSIDE_EXEMPT_SELECTOR =
  '[data-slot="image-lightbox"], [data-slot="select-content"], [role="listbox"], [role="dialog"], [role="alertdialog"]';

export interface KeyboardViewportLayout {
  /** 弹窗相对 layout viewport 中心需要向上偏移的像素值（正数表示上移）。 */
  offsetY: number;
  /** 键盘弹起时收敛的最大高度（px）；未弹起时为 null，沿用默认 max-h。 */
  maxHeight: number | null;
}

/**
 * 计算移动端软键盘弹起时弹窗的垂直偏移与最大高度：
 * 1. 桌面端（宽度 >= 768px）、缺少 visualViewport 或处于双指缩放（scale > 1.05）时不介入。
 * 2. 高度差未超过 100px（普通浏览器地址栏显隐）时不介入。
 * 3. 软键盘弹起时，将 top-1/2 基准精确移至可视区域中心（offsetTop + height / 2），
 *    并将 maxHeight 收敛为可视高度减去 24px 边距，防止高弹窗标题栏被顶裁。
 */
export function calculateKeyboardViewportLayout(win?: {
  innerWidth: number;
  innerHeight: number;
  visualViewport?: {
    height: number;
    offsetTop?: number;
    scale?: number;
  } | null;
}): KeyboardViewportLayout {
  if (!win || !win.visualViewport) {
    return { offsetY: 0, maxHeight: null };
  }
  if (win.innerWidth >= 768) {
    return { offsetY: 0, maxHeight: null };
  }
  const viewport = win.visualViewport;
  if ((viewport.scale ?? 1) > 1.05) {
    return { offsetY: 0, maxHeight: null };
  }
  const keyboardHeight = Math.max(0, win.innerHeight - viewport.height);
  if (keyboardHeight <= 100) {
    return { offsetY: 0, maxHeight: null };
  }
  const offsetTop = viewport.offsetTop ?? 0;
  const visibleCenterY = offsetTop + viewport.height / 2;
  const offsetY = Math.round(win.innerHeight / 2 - visibleCenterY);
  const maxHeight = Math.max(200, Math.floor(viewport.height - 24));
  return { offsetY, maxHeight };
}

/** 兼容旧调用方：仅返回移动端软键盘弹起时的向上偏移像素值。 */
export function calculateKeyboardOffset(win?: {
  innerWidth: number;
  innerHeight: number;
  visualViewport?: {
    height: number;
    offsetTop?: number;
    scale?: number;
  } | null;
}): number {
  return calculateKeyboardViewportLayout(win).offsetY;
}

/**
 * 生成 Tailwind v4 弹窗软键盘适配样式：
 * Tailwind v4 将 -translate-x-1/2 / -translate-y-1/2 编译为独立 CSS 属性 translate，
 * 此处必须覆盖 translate 而非 transform，避免两者叠加导致双倍左偏/上移。
 */
export function buildKeyboardDialogStyle(
  layout: KeyboardViewportLayout,
  extraStyle?: React.CSSProperties,
): React.CSSProperties | undefined {
  const dynamicStyle: React.CSSProperties = {};
  if (layout.offsetY !== 0) {
    dynamicStyle.translate = `-50% calc(-50% - ${layout.offsetY}px)`;
  }
  if (layout.maxHeight !== null) {
    dynamicStyle.maxHeight = `${layout.maxHeight}px`;
  }
  if (Object.keys(dynamicStyle).length === 0) {
    return extraStyle;
  }
  return { ...dynamicStyle, ...extraStyle };
}

/** 监听移动端软键盘 / visualViewport 变化并返回弹窗垂直偏移与最大高度。 */
export function useVirtualKeyboardLayout(): KeyboardViewportLayout {
  const [layout, setLayout] = React.useState<KeyboardViewportLayout>({
    offsetY: 0,
    maxHeight: null,
  });

  React.useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) return;

    const viewport = window.visualViewport;
    const handleViewportChange = () => {
      const next = calculateKeyboardViewportLayout(window);
      setLayout((prev) =>
        prev.offsetY !== next.offsetY || prev.maxHeight !== next.maxHeight
          ? next
          : prev,
      );
    };

    viewport.addEventListener('resize', handleViewportChange);
    viewport.addEventListener('scroll', handleViewportChange);
    handleViewportChange();

    return () => {
      viewport.removeEventListener('resize', handleViewportChange);
      viewport.removeEventListener('scroll', handleViewportChange);
    };
  }, []);

  return layout;
}

/** 兼容旧调用方：仅订阅移动端软键盘向上偏移像素值。 */
export function useVirtualKeyboardOffset(): number {
  return useVirtualKeyboardLayout().offsetY;
}

export const DialogContent = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(
  (
    {
      className,
      overlayClassName,
      children,
      style,
      onInteractOutside,
      onPointerDownOutside,
      ...props
    },
    ref,
  ) => {
    const keyboardLayout = useVirtualKeyboardLayout();

    return (
      <DialogPortal>
        <DialogOverlay className={overlayClassName} />
        <DialogPrimitive.Content
          ref={ref}
          className={cn(
            'fixed top-1/2 left-1/2 z-50 flex max-h-[90dvh] w-[min(calc(100vw-24px),560px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-card text-card-foreground shadow-2xl outline-none transition-[translate] duration-150 ease-out',
            className,
          )}
          style={buildKeyboardDialogStyle(keyboardLayout, style)}
          onInteractOutside={(event) => {
            if (shouldIgnoreOutsideInteraction(event, DIALOG_OUTSIDE_EXEMPT_SELECTOR)) {
              event.preventDefault();
            }
            onInteractOutside?.(event);
          }}
          onPointerDownOutside={(event) => {
            if (shouldIgnoreOutsideInteraction(event, DIALOG_OUTSIDE_EXEMPT_SELECTOR)) {
              event.preventDefault();
            }
            onPointerDownOutside?.(event);
          }}
          {...props}
        >
          {children}
        </DialogPrimitive.Content>
      </DialogPortal>
    );
  },
);
DialogContent.displayName = DialogPrimitive.Content.displayName;

export interface DialogHeaderProps
  extends React.HTMLAttributes<HTMLDivElement> {
  closeLabel?: string;
  hideClose?: boolean;
  onCloseClick?: () => void;
}

export function DialogHeader({
  className,
  children,
  closeLabel,
  hideClose = false,
  onCloseClick,
  ...props
}: DialogHeaderProps) {
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-card px-4 py-3',
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
        {children}
      </div>
      {!hideClose ? (
        <DialogPrimitive.Close asChild>
          <CloseButton
            label={closeLabel}
            surface="surface"
            onClick={onCloseClick}
          />
        </DialogPrimitive.Close>
      ) : null}
    </div>
  );
}

export const DialogTitle = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn('m-0 text-sm font-semibold text-foreground', className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

export const DialogDescription = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn('m-0 text-xs text-muted-foreground', className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;
