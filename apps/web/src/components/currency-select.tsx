import { useI18n } from '@/design-system.js';
import { Select } from '@/components/ui/select.js';
import { buildCurrencyOptions } from '@/lib/locale-format.js';

export interface CurrencySelectProps {
  /** 当前 ISO 4217 币种代码（或允许为空字符串） */
  value: string;
  /** 变更后的规范化大写币种代码 */
  onValueChange: (currency: string) => void;
  /** 是否保留“未选择”空选项，开启后已选币种也可切换回空值 */
  allowEmpty?: boolean;
  /** 空选项展示文本 */
  emptyLabel?: string;
  required?: boolean;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
}

/**
 * 统一币种下拉选择器：复用 ISO 币种选项构造与大小写规范化，避免各页重复拼装选项。
 */
export function CurrencySelect({
  value,
  onValueChange,
  allowEmpty = false,
  emptyLabel,
  required,
  disabled,
  id,
  ariaLabel,
  className,
}: CurrencySelectProps) {
  const { locale, t } = useI18n();
  const normalizedValue = value.trim().toUpperCase();
  const options = buildCurrencyOptions(normalizedValue, locale);

  return (
    <Select
      aria-label={ariaLabel}
      className={className}
      disabled={disabled}
      id={id}
      required={required}
      value={normalizedValue}
      onChange={(event) => onValueChange(event.target.value.trim().toUpperCase())}
    >
      {allowEmpty ? (
        <option value="">{emptyLabel ?? t('settings.selectCurrency')}</option>
      ) : null}
      {options.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </Select>
  );
}
