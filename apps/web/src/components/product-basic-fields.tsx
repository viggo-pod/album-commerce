import type { ReactNode } from 'react';

import { useI18n } from '@/design-system.js';
import { CurrencySelect } from '@/components/currency-select.js';
import { Input } from '@/components/ui/input.js';
import { Select } from '@/components/ui/select.js';
import { sanitizeDecimalInput } from '@/lib/locale-format.js';

export interface ProductBasicFieldsProps {
  name: string;
  onNameChange: (value: string) => void;
  summary: string;
  onSummaryChange: (value: string) => void;
  itemNumber: string;
  onItemNumberChange: (value: string) => void;
  price: string;
  onPriceChange: (value: string) => void;
  /** 多规格模式下顶部价格只读展示最低起价 */
  priceReadOnly?: boolean;
  priceHint?: string;
  currency: string;
  onCurrencyChange: (value: string) => void;
  availability: string;
  onAvailabilityChange: (value: string) => void;
  minOrderQuantity: string;
  onMinOrderQuantityChange: (value: string) => void;
  mixBatchRule: string;
  onMixBatchRuleChange: (value: string) => void;
  /** 可选 SKU 字段（详情编辑页启用，快速新建页不传） */
  sku?: string;
  onSkuChange?: (value: string) => void;
  /** 货号后的品牌选择器槽位 */
  brandField?: ReactNode;
  /** 末尾附加字段槽位（如封面、分类、标签等） */
  trailingFields?: ReactNode;
}

/**
 * 商品基础字段组：统一商品新建与详情编辑页的重复表单字段及长度、精度约束。
 */
export function ProductBasicFields({
  name,
  onNameChange,
  summary,
  onSummaryChange,
  itemNumber,
  onItemNumberChange,
  price,
  onPriceChange,
  priceReadOnly = false,
  priceHint,
  currency,
  onCurrencyChange,
  availability,
  onAvailabilityChange,
  minOrderQuantity,
  onMinOrderQuantityChange,
  mixBatchRule,
  onMixBatchRuleChange,
  sku,
  onSkuChange,
  brandField,
  trailingFields,
}: ProductBasicFieldsProps) {
  const { t } = useI18n();

  return (
    <div className="grid grid-cols-2 gap-2.5 [&>*]:min-w-0">
      <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        {t('admin.productEditor.name')}
        <Input
          maxLength={200}
          required
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
        />
      </label>
      <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        {t('admin.productEditor.summary')}
        <Input
          maxLength={500}
          value={summary}
          onChange={(event) => onSummaryChange(event.target.value)}
        />
      </label>
      {onSkuChange ? (
        <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
          SKU
          <Input
            maxLength={100}
            value={sku ?? ''}
            onChange={(event) => onSkuChange(event.target.value)}
          />
        </label>
      ) : null}
      <label
        className={
          onSkuChange
            ? 'flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground'
            : 'col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground'
        }
      >
        {t('admin.productEditor.itemNumber')}
        <Input
          maxLength={100}
          value={itemNumber}
          onChange={(event) => onItemNumberChange(event.target.value)}
        />
      </label>
      {brandField ? <div className="col-span-2 min-w-0">{brandField}</div> : null}
      <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
        {t('admin.productEditor.price')}
        <Input
          disabled={priceReadOnly}
          inputMode="decimal"
          pattern="^\d*(\.\d*)?$"
          readOnly={priceReadOnly}
          type="text"
          value={price}
          onChange={(event) =>
            onPriceChange(sanitizeDecimalInput(event.target.value))
          }
        />
        {priceHint ? (
          <span className="text-[11px] font-normal text-muted-foreground">
            {priceHint}
          </span>
        ) : null}
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
        {t('admin.orders.currency')}
        <CurrencySelect
          required
          value={currency}
          onValueChange={onCurrencyChange}
        />
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
        {t('admin.productEditor.availability')}
        <Select
          className="min-w-0"
          value={availability}
          onChange={(event) => onAvailabilityChange(event.target.value)}
        >
          <option value="available">{t('admin.productEditor.availAvailable')}</option>
          <option value="limited">{t('admin.productEditor.availLimited')}</option>
          <option value="out_of_stock">{t('admin.productEditor.availOutOfStock')}</option>
          <option value="contact_for_price">{t('admin.productEditor.availContact')}</option>
        </Select>
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
        {t('admin.productEditor.moq')}
        <Input
          max="1000000"
          min="1"
          required
          step="1"
          type="number"
          value={minOrderQuantity}
          onChange={(event) => onMinOrderQuantityChange(event.target.value)}
        />
      </label>
      <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        {t('admin.productEditor.mixBatchRule')}
        <Input
          maxLength={1000}
          value={mixBatchRule}
          onChange={(event) => onMixBatchRuleChange(event.target.value)}
        />
      </label>
      {trailingFields ? <div className="col-span-2 min-w-0">{trailingFields}</div> : null}
    </div>
  );
}
