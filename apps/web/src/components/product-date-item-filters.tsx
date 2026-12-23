import { SearchInput } from '@/components/search-input.js';
import { Input } from '@/components/ui/input.js';

export interface ProductDateItemFiltersProps {
  itemNumber: string;
  onItemNumberChange: (value: string) => void;
  onItemNumberSearch: () => void;
  createdFrom: string;
  onCreatedFromChange: (value: string) => void;
  createdTo: string;
  onCreatedToChange: (value: string) => void;
  itemNumberLabel: string;
  createdFromLabel: string;
  createdToLabel: string;
}

/**
 * 货号与创建日期范围筛选组：复用用户端目录筛选与管理端商品筛选的同构控件结构。
 */
export function ProductDateItemFilters({
  itemNumber,
  onItemNumberChange,
  onItemNumberSearch,
  createdFrom,
  onCreatedFromChange,
  createdTo,
  onCreatedToChange,
  itemNumberLabel,
  createdFromLabel,
  createdToLabel,
}: ProductDateItemFiltersProps) {
  return (
    <>
      <div className="col-span-full flex flex-col gap-1 text-xs font-medium text-muted-foreground @3xl:col-span-1">
        <span>{itemNumberLabel}</span>
        <SearchInput
          ariaLabel={itemNumberLabel}
          value={itemNumber}
          onChange={onItemNumberChange}
          onSearch={onItemNumberSearch}
        />
      </div>
      <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
        {createdFromLabel}
        <Input
          className="min-w-0"
          max={createdTo || undefined}
          type="date"
          value={createdFrom}
          onChange={(event) => onCreatedFromChange(event.target.value)}
        />
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
        {createdToLabel}
        <Input
          className="min-w-0"
          min={createdFrom || undefined}
          type="date"
          value={createdTo}
          onChange={(event) => onCreatedToChange(event.target.value)}
        />
      </label>
    </>
  );
}
