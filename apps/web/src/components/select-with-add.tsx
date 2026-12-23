import { Plus } from 'lucide-react';
import { useId, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';

import { useI18n } from '../design-system.js';
import { adminApiGateway } from '../lib/admin-api-gateway.js';
import { Button } from './ui/button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog.js';
import { Input } from './ui/input.js';
import { Select } from './ui/select.js';
import { showToast } from './ui/toast.js';

export interface AddItemDialogButtonProps {
  addLabel: string;
  inputPlaceholder?: string;
  onAdd: (name: string) => Promise<void>;
  disabled?: boolean;
  className?: string;
}

/** 通用“+”按钮与弹窗：用于分类、标签、品牌、文件夹、定价分组等自定义条目新增。 */
export function AddItemDialogButton({
  addLabel,
  inputPlaceholder,
  onAdd,
  disabled,
  className = 'size-10 shrink-0',
}: AddItemDialogButtonProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    const trimmed = draftName.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onAdd(trimmed);
      setDraftName('');
      setOpen(false);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button
        aria-label={addLabel}
        className={className}
        disabled={disabled}
        size="icon"
        title={addLabel}
        type="button"
        variant="outline"
        onClick={() => {
          setDraftName('');
          setOpen(true);
        }}
      >
        <Plus aria-hidden="true" className="size-4" />
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="w-[min(92vw,24rem)] shadow-[var(--ac-shadow-md)]">
          <DialogHeader className="px-5 py-3.5">
            <DialogTitle className="text-base">{addLabel}</DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto p-5">
            <DialogDescription className="sr-only">
              {addLabel}
            </DialogDescription>
            <form className="mt-3 flex flex-col gap-3" onSubmit={(e) => void handleSubmit(e)}>
              <Input
                aria-label={inputPlaceholder ?? addLabel}
                autoFocus
                maxLength={100}
                placeholder={inputPlaceholder ?? addLabel}
                required
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
              />
              <div className="flex justify-end gap-2">
                <Button
                  disabled={submitting}
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => setOpen(false)}
                >
                  {t('common.cancel')}
                </Button>
                <Button
                  disabled={submitting || !draftName.trim()}
                  size="sm"
                  type="submit"
                >
                  {submitting ? t('common.saving') : t('common.confirm')}
                </Button>
              </div>
            </form>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export interface SelectWithAddProps {
  id?: string;
  label?: string;
  value: string;
  onChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  children: ReactNode;
  addLabel: string;
  inputPlaceholder?: string;
  onAdd: (name: string) => Promise<void>;
  disabled?: boolean;
  required?: boolean;
}

/** 带右侧“+”弹窗新增入口的下拉框：新增条目后实时回填并更新下拉选项。 */
export function SelectWithAdd({
  id,
  label,
  value,
  onChange,
  children,
  addLabel,
  inputPlaceholder,
  onAdd,
  disabled,
  required,
}: SelectWithAddProps) {
  const autoId = useId();
  const selectId = id ?? autoId;
  const row = (
    <div className="flex items-center gap-1.5">
      <Select
        className="min-w-0 flex-1"
        disabled={disabled}
        id={selectId}
        required={required}
        value={value}
        onChange={onChange}
      >
        {children}
      </Select>
      <AddItemDialogButton
        addLabel={addLabel}
        disabled={disabled}
        inputPlaceholder={inputPlaceholder}
        onAdd={onAdd}
      />
    </div>
  );

  if (!label) {
    return row;
  }

  return (
    <div className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
      <label htmlFor={selectId}>{label}</label>
      {row}
    </div>
  );
}

export type TaxonomyKind = 'category' | 'tag' | 'brand' | 'mediaTag';

export interface TaxonomyOptionItem {
  id: string;
  name: string;
}

const TAXONOMY_CREATE_PATH: Record<TaxonomyKind, string> = {
  category: adminApiGateway.paths.categories,
  tag: adminApiGateway.paths.tags,
  brand: adminApiGateway.paths.brands,
  mediaTag: adminApiGateway.paths.mediaTags,
};

async function createTaxonomyItem<T extends TaxonomyOptionItem>(
  kind: TaxonomyKind,
  name: string,
): Promise<T> {
  return adminApiGateway.post<T>(TAXONOMY_CREATE_PATH[kind], {
    name,
  });
}

export interface TaxonomySelectWithAddProps<
  T extends TaxonomyOptionItem = TaxonomyOptionItem,
> {
  id?: string;
  label?: string;
  kind: TaxonomyKind;
  items: T[];
  value: string;
  onValueChange: (nextValue: string) => void;
  onCreated?: (created: T) => void;
  valueKey?: 'id' | 'name';
  emptyOptionLabel: string;
  addLabel: string;
  inputPlaceholder?: string;
  createdToastMessage: string;
  disabled?: boolean;
  required?: boolean;
}

/** 分类/标签/品牌专用下拉列表公共组件：右侧自带“+”弹窗新增入口，新增后自动同步列表并选中。 */
export function TaxonomySelectWithAdd<
  T extends TaxonomyOptionItem = TaxonomyOptionItem,
>({
  id,
  label,
  kind,
  items,
  value,
  onValueChange,
  onCreated,
  valueKey = 'id',
  emptyOptionLabel,
  addLabel,
  inputPlaceholder,
  createdToastMessage,
  disabled,
  required,
}: TaxonomySelectWithAddProps<T>) {
  return (
    <SelectWithAdd
      addLabel={addLabel}
      disabled={disabled}
      id={id}
      inputPlaceholder={inputPlaceholder}
      label={label}
      required={required}
      value={value}
      onAdd={async (newName) => {
        const created = await createTaxonomyItem<T>(kind, newName);
        adminApiGateway.invalidateCache(TAXONOMY_CREATE_PATH[kind]);
        onCreated?.(created);
        onValueChange(valueKey === 'name' ? created.name : created.id);
        showToast(createdToastMessage);
      }}
      onChange={(event) => onValueChange(event.target.value)}
    >
      <option value="">{emptyOptionLabel}</option>
      {items.map((item) => (
        <option key={item.id} value={valueKey === 'name' ? item.name : item.id}>
          {item.name}
        </option>
      ))}
    </SelectWithAdd>
  );
}

export interface TaxonomyChecklistWithAddProps<
  T extends TaxonomyOptionItem = TaxonomyOptionItem,
> {
  kind: TaxonomyKind;
  legend: string;
  items: T[];
  selectedIds: string[];
  onToggleId: (id: string) => void;
  onCreated?: (created: T) => void;
  addLabel: string;
  inputPlaceholder?: string;
  createdToastMessage: string;
  disabled?: boolean;
}

/** 分类/标签多选列表公共组件：标题右侧自带“+”弹窗新增入口，新增后自动加入并勾选。 */
export function TaxonomyChecklistWithAdd<
  T extends TaxonomyOptionItem = TaxonomyOptionItem,
>({
  kind,
  legend,
  items,
  selectedIds,
  onToggleId,
  onCreated,
  addLabel,
  inputPlaceholder,
  createdToastMessage,
  disabled,
}: TaxonomyChecklistWithAddProps<T>) {
  return (
    <fieldset className="m-0 flex min-w-0 max-w-full flex-col gap-2 rounded-[var(--ac-panel-radius)] border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <legend className="px-1 text-xs font-semibold text-foreground">{legend}</legend>
        <AddItemDialogButton
          addLabel={addLabel}
          className="size-8 shrink-0"
          disabled={disabled}
          inputPlaceholder={inputPlaceholder}
          onAdd={async (newName) => {
            const created = await createTaxonomyItem<T>(kind, newName);
            adminApiGateway.invalidateCache(TAXONOMY_CREATE_PATH[kind]);
            onCreated?.(created);
            onToggleId(created.id);
            showToast(createdToastMessage);
          }}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        {items.map((item) => (
          <label
            className="inline-flex min-h-9 items-center gap-2 rounded-[var(--ac-panel-radius)] border border-border bg-muted/25 px-2.5 py-1 text-xs text-foreground"
            key={item.id}
          >
            <input
              checked={selectedIds.includes(item.id)}
              className="size-4 accent-primary"
              disabled={disabled}
              type="checkbox"
              onChange={() => onToggleId(item.id)}
            />
            <span>{item.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
