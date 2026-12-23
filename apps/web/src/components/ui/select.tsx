import * as React from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

import { cn } from '@/lib/utils.js';

interface ParsedOption {
  value: string;
  label: string;
  disabled: boolean;
}

function nodeText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(nodeText).join('');
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return nodeText(node.props.children);
  }
  return '';
}

function extractOptions(children: React.ReactNode): ParsedOption[] {
  const options: ParsedOption[] = [];
  for (const child of React.Children.toArray(children)) {
    if (!React.isValidElement(child)) continue;
    if (child.type === React.Fragment) {
      const fragmentProps = child.props as { children?: React.ReactNode };
      options.push(...extractOptions(fragmentProps.children));
      continue;
    }
    if (child.type === 'optgroup') {
      const groupProps = child.props as { children?: React.ReactNode };
      options.push(...extractOptions(groupProps.children));
      continue;
    }
    if (child.type === 'option') {
      const optionProps = child.props as React.OptionHTMLAttributes<HTMLOptionElement>;
      const label = nodeText(optionProps.children).trim();
      const value =
        optionProps.value !== undefined ? String(optionProps.value) : label;
      options.push({
        value,
        label,
        disabled: Boolean(optionProps.disabled),
      });
    }
  }
  return options;
}

interface MenuPosition {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

// 锚定式下拉菜单：直接相对触发器定位并做视口边界钳制，消除原生 select 在容器布局下的展开位置偏移；
// 同时保留隐藏原生 <select> 以兼容无障碍标签关联与自动化脚本 selectOption 调用。
export const Select = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(({ className, children, disabled, value, defaultValue, onChange, ...props }, ref) => {
  const selectRef = React.useRef<HTMLSelectElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);

  const options = React.useMemo(() => extractOptions(children), [children]);
  const isControlled = value !== undefined;
  const [uncontrolledValue, setUncontrolledValue] = React.useState<string>(() => {
    if (defaultValue !== undefined) return String(defaultValue);
    return options[0]?.value ?? '';
  });
  const currentValue = isControlled ? String(value) : uncontrolledValue;
  const selectedOption =
    options.find((opt) => opt.value === currentValue) ??
    (isControlled ? undefined : options[0]);

  const [open, setOpen] = React.useState(false);
  const [menuPos, setMenuPos] = React.useState<MenuPosition | null>(null);

  const mergeSelectRef = React.useCallback(
    (node: HTMLSelectElement | null) => {
      selectRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref],
  );

  const updateMenuPosition = React.useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportMargin = 8;
    const width = Math.min(rect.width, window.innerWidth - viewportMargin * 2);
    const left = Math.max(
      viewportMargin,
      Math.min(rect.left, window.innerWidth - width - viewportMargin),
    );
    const spaceBelow = window.innerHeight - rect.bottom - viewportMargin;
    const spaceAbove = rect.top - viewportMargin;
    const estimatedHeight = Math.min(options.length * 40 + 12, 240);
    const openUpward = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
    if (openUpward) {
      setMenuPos({
        bottom: window.innerHeight - rect.top + 4,
        left,
        width,
        maxHeight: Math.max(120, Math.min(240, spaceAbove - 4)),
      });
    } else {
      setMenuPos({
        top: rect.bottom + 4,
        left,
        width,
        maxHeight: Math.max(120, Math.min(240, spaceBelow - 4)),
      });
    }
  }, [options.length]);

  React.useEffect(() => {
    if (!open) return undefined;
    updateMenuPosition();
    const handleViewportChange = () => updateMenuPosition();
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, updateMenuPosition]);

  function commitValue(nextVal: string) {
    if (!isControlled) {
      setUncontrolledValue(nextVal);
    }
    const selectEl = selectRef.current;
    if (selectEl) {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        'value',
      )?.set;
      setter?.call(selectEl, nextVal);
      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
    }
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <div
      className={cn('relative inline-flex w-full items-center', className)}
      data-slot="select"
    >
      <select
        ref={mergeSelectRef}
        className="pointer-events-none absolute inset-0 size-full opacity-0"
        defaultValue={defaultValue}
        disabled={disabled}
        tabIndex={-1}
        value={value}
        onChange={(event) => {
          if (!isControlled) {
            setUncontrolledValue(event.currentTarget.value);
          }
          onChange?.(event);
        }}
        {...props}
      >
        {children}
      </select>
      <button
        ref={triggerRef}
        aria-expanded={open}
        aria-haspopup="listbox"
        className="flex min-h-8 w-full items-center justify-between gap-1.5 rounded-[var(--ac-btn-radius)] border border-input bg-card px-2.5 py-1 text-left text-xs font-normal text-foreground shadow-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        data-slot="select-trigger"
        disabled={disabled}
        type="button"
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
        }}
      >
        <span className="min-w-0 flex-1 truncate">
          {selectedOption?.label ?? ''}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150',
            open && 'rotate-180',
          )}
        />
      </button>
      {open && menuPos && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={menuRef}
              className="fixed z-50 overflow-y-auto rounded-[var(--ac-panel-radius)] border border-border bg-popover p-1 text-popover-foreground shadow-[var(--ac-shadow-md)]"
              data-slot="select-content"
              role="listbox"
              style={{
                top: menuPos.top,
                bottom: menuPos.bottom,
                left: menuPos.left,
                minWidth: menuPos.width,
                maxWidth: 'calc(100vw - 16px)',
                maxHeight: menuPos.maxHeight,
              }}
            >
              {options.map((opt) => {
                const selected = opt.value === currentValue;
                return (
                  <button
                    key={opt.value}
                    aria-selected={selected}
                    className={cn(
                      'flex min-h-8 w-full items-center justify-between gap-2 rounded-[calc(var(--ac-panel-radius)-2px)] px-2.5 py-1 text-left text-xs transition-colors sm:text-sm',
                      selected
                        ? 'bg-accent font-medium text-accent-foreground'
                        : 'text-popover-foreground',
                      opt.disabled && 'cursor-not-allowed opacity-45',
                    )}
                    data-slot="select-item"
                    disabled={opt.disabled}
                    role="option"
                    type="button"
                    onClick={() => {
                      if (!opt.disabled) commitValue(opt.value);
                    }}
                  >
                    <span className="truncate">{opt.label}</span>
                    {selected ? (
                      <Check aria-hidden="true" className="size-3.5 shrink-0" />
                    ) : null}
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
});
Select.displayName = 'Select';
