import { Calculator } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '@/components/ui/button.js';
import { Card } from '@/components/ui/card.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.js';
import { CurrencySelect } from '@/components/currency-select.js';
import { Input } from '@/components/ui/input.js';
import { Select } from '@/components/ui/select.js';
import { SelectWithAdd } from '@/components/select-with-add.js';
import { showToast } from '@/components/ui/toast.js';
import { adminApiGateway } from '@/lib/admin-api-gateway.js';
import { MobileInlineEmpty } from '@/components/mobile-inline-empty.js';
import {
  currencyFractionDigits,
  formatDateTime,
  formatMoney,
  parseMajorAmount,
} from '@/lib/locale-format.js';
import { enumLabel, useI18n, usePublicSettings } from '@/design-system.js';
import { MobileInlineLoading } from '@/components/mobile-inline-loading.js';
import { PaginationBar, useListPagination } from '@/components/pagination-bar.js';

interface PricingGroup {
  id: string;
  name: string;
}

interface Product {
  id: string;
  name: string;
  status?: string;
  currency: string;
  minOrderQuantity: number;
}

interface Variant {
  id: string;
  name: string;
  sku: string;
  currency: string;
  minOrderQuantity: number;
}

interface PriceRule {
  id: string;
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  minQuantity: number;
  priceAmount: number;
  currency: string;
  validFrom: string;
  validUntil: string | null;
}

interface Quote {
  items: Array<{
    productId: string;
    variantId: string | null;
    quantity: number;
    unitPriceAmount: number;
    lineTotalAmount: number;
    currency: string;
    minQuantity: number;
  }>;
}

function localDateTime(value: Date): string {
  const adjusted = new Date(
    value.getTime() - value.getTimezoneOffset() * 60_000,
  );
  return adjusted.toISOString().slice(0, 16);
}

export function AdminPricingPage() {
  const { locale, timeZone, t } = useI18n();
  const { defaultCurrency } = usePublicSettings();
  const fallbackCurrency = defaultCurrency || 'AUD';
  const defaultCurrencyRef = useRef(fallbackCurrency);
  defaultCurrencyRef.current = fallbackCurrency;
  const [loading, setLoading] = useState(true);
  const [groups, setGroups] = useState<PricingGroup[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [variants, setVariants] = useState<Variant[]>([]);
  const [rules, setRules] = useState<PriceRule[]>([]);
  const [groupId, setGroupId] = useState('');
  const [productId, setProductId] = useState('');
  const [variantId, setVariantId] = useState('');
  const [minQuantity, setMinQuantity] = useState('1');
  const [priceAmount, setPriceAmount] = useState('');
  const [currency, setCurrency] = useState(() => fallbackCurrency);
  const currencyTouchedRef = useRef(false);
  const [validFrom, setValidFrom] = useState(() => localDateTime(new Date()));
  const [validUntil, setValidUntil] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewGroupId, setPreviewGroupId] = useState('');
  const [previewProductId, setPreviewProductId] = useState('');
  const [previewVariantId, setPreviewVariantId] = useState('');
  const [previewVariants, setPreviewVariants] = useState<Variant[]>([]);
  const [quoteQuantity, setQuoteQuantity] = useState('1');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [removingRuleId, setRemovingRuleId] = useState<string | null>(null);
  const {
    pagedItems: pagedRules,
    paginationProps: rulePaginationProps,
  } = useListPagination(rules, 20);

  useEffect(() => {
    setLoading(true);
    void Promise.all([
      adminApiGateway.get<PricingGroup[]>(adminApiGateway.paths.pricingGroups),
      adminApiGateway.get<Product[]>(adminApiGateway.paths.products),
    ])
      .then(([loadedGroups, loadedProducts]) => {
        setGroups(loadedGroups);
        setProducts(loadedProducts);
        setGroupId(loadedGroups[0]?.id ?? '');
        setProductId(loadedProducts[0]?.id ?? '');
        if (!currencyTouchedRef.current) {
          setCurrency(loadedProducts[0]?.currency ?? defaultCurrencyRef.current);
        }
      })
      .catch((error) =>
        setMessage(
          error instanceof Error
            ? error.message
            : t('pricing.loadFailed'),
        ),
      )
      .finally(() => setLoading(false));
  }, [t]);

  useEffect(() => {
    // 店铺默认币种异步就绪且无商品覆盖、用户也未手动修改时自动对齐
    if (defaultCurrency && !productId && !currencyTouchedRef.current) {
      setCurrency(defaultCurrency);
    }
  }, [defaultCurrency, productId]);

  useEffect(() => {
    setQuote(null);
    setPreviewError(null);
  }, [previewGroupId, previewProductId, previewVariantId]);

  useEffect(() => {
    if (!previewOpen || !previewProductId) {
      setPreviewVariants([]);
      return;
    }
    let active = true;
    void adminApiGateway.get<Product & { variants: Variant[] }>(
      adminApiGateway.paths.product(previewProductId),
    )
      .then((product) => {
        if (!active) return;
        setPreviewVariants(product.variants);
        setPreviewVariantId((current) =>
          product.variants.some((v) => v.id === current) ? current : '',
        );
      })
      .catch(() => {
        if (active) setPreviewVariants([]);
      });
    return () => {
      active = false;
    };
  }, [previewOpen, previewProductId]);

  useEffect(() => {
    if (!groupId) {
      setRules([]);
      return;
    }
    void adminApiGateway.get<PriceRule[]>(
      adminApiGateway.paths.pricingGroupRules(groupId),
    )
      .then(setRules)
      .catch((error) =>
        setMessage(
          error instanceof Error
            ? error.message
            : t('pricing.rulesLoadFailed'),
        ),
      );
  }, [groupId, t]);

  useEffect(() => {
    if (!productId) {
      setVariants([]);
      return;
    }
    void adminApiGateway.get<Product & { variants: Variant[] }>(
      adminApiGateway.paths.product(productId),
    )
      .then((product) => {
        setVariants(product.variants);
        currencyTouchedRef.current = false;
        setCurrency(product.currency || defaultCurrencyRef.current);
        setVariantId('');
      })
      .catch((error) =>
        setMessage(
          error instanceof Error
            ? error.message
            : t('pricing.variantsLoadFailed'),
        ),
      );
  }, [productId, t]);

  const selectedProduct = products.find((item) => item.id === productId);
  const selectedVariant = variantId
    ? variants.find((item) => item.id === variantId)
    : undefined;
  const targetCurrency =
    selectedVariant?.currency || selectedProduct?.currency || defaultCurrencyRef.current;
  const currencyMismatch = Boolean(productId && currency !== targetCurrency);

  async function createGroup(newName: string) {
    setMessage(null);
    try {
      const group = await adminApiGateway.post<PricingGroup>(
        adminApiGateway.paths.pricingGroups,
        { name: newName },
      );
      setGroups((current) => [...current, group]);
      setGroupId(group.id);
      showToast(t('pricing.groupCreated'));
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('pricing.groupCreateFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
      throw error;
    }
  }

  async function createRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    setQuote(null);
    if (currencyMismatch) {
      const msg = t('pricing.currencyFollowTarget', { currency: targetCurrency });
      setMessage(msg);
      showToast(msg, { variant: 'error' });
      return;
    }
    try {
      await adminApiGateway.post<PriceRule>(
        adminApiGateway.paths.pricingGroupRules(groupId),
        {
          productId,
          variantId: variantId || null,
          minQuantity: Number(minQuantity),
          priceAmount: parseMajorAmount(priceAmount, currency),
          currency,
          validFrom: new Date(validFrom).toISOString(),
          validUntil: validUntil ? new Date(validUntil).toISOString() : null,
        },
      );
      setRules(
        await adminApiGateway.get<PriceRule[]>(
          adminApiGateway.paths.pricingGroupRules(groupId),
        ),
      );
      showToast(t('pricing.ruleCreated'));
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('pricing.ruleCreateFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    }
  }

  async function removeRule(ruleId: string) {
    if (removingRuleId === ruleId) return;
    setRemovingRuleId(ruleId);
    setMessage(null);
    try {
      await adminApiGateway.delete(adminApiGateway.paths.pricingRule(ruleId));
      setRules((current) => current.filter((rule) => rule.id !== ruleId));
      showToast(t('pricing.ruleDeleted'));
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('pricing.ruleDeleteFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setRemovingRuleId(null);
    }
  }

  function openPreviewDialog() {
    setPreviewGroupId(groupId);
    setPreviewProductId(productId || products[0]?.id || '');
    setPreviewVariantId(variantId);
    setQuote(null);
    setPreviewError(null);
    setPreviewOpen(true);
  }

  async function previewQuote() {
    if (previewing) return;
    setMessage(null);
    setPreviewError(null);
    if (!previewProductId) {
      const msg = t('pricing.quoteUnavailable');
      setQuote(null);
      setPreviewError(msg);
      showToast(msg, { variant: 'error' });
      return;
    }
    const parsedQuantity = Number(quoteQuantity);
    if (!Number.isInteger(parsedQuantity) || parsedQuantity < 1) {
      const msg = t('pricing.previewInvalidQuantity');
      setQuote(null);
      setPreviewError(msg);
      showToast(msg, { variant: 'error' });
      return;
    }
    setPreviewing(true);
    try {
      setQuote(
        await adminApiGateway.post<Quote>(adminApiGateway.paths.pricingPreview, {
          pricingGroupId: previewGroupId || null,
          items: [
            {
              productId: previewProductId,
              variantId: previewVariantId || null,
              quantity: parsedQuantity,
            },
          ],
        }),
      );
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('pricing.quoteUnavailable');
      setQuote(null);
      setPreviewError(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setPreviewing(false);
    }
  }

  return (
    <section className="@container flex flex-col gap-4">
      {loading ? (
        <MobileInlineLoading label={t('pricing.loading')} />
      ) : null}
      <Card className="flex flex-col gap-3 p-3.5">
        <SelectWithAdd
          addLabel={t('pricing.createGroupBtn')}
          inputPlaceholder={t('pricing.groupName')}
          label={t('pricing.groupLabel')}
          value={groupId}
          onAdd={createGroup}
          onChange={(event) => setGroupId(event.target.value)}
        >
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </SelectWithAdd>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <span className="text-xs text-muted-foreground">
            {t('pricing.previewHeading')}
          </span>
          <Button
            data-testid="pricing-open-preview"
            disabled={!products.length}
            size="sm"
            type="button"
            variant="outline"
            onClick={openPreviewDialog}
          >
            <Calculator aria-hidden="true" className="size-3.5" />
            {t('pricing.previewOpenBtn')}
          </Button>
        </div>
      </Card>
      <Card className="p-3.5">
        <form className="flex flex-col gap-3" onSubmit={createRule}>
          <h2 className="m-0 text-sm font-semibold text-foreground">
            {t('pricing.addRuleTitle')}
          </h2>
          <div className="grid grid-cols-2 gap-2.5 [&>*]:min-w-0">
            <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground @xl:col-span-1">
              {t('pricing.product')}
              <Select
                className="min-w-0"
                required
                value={productId}
                onChange={(event) => setProductId(event.target.value)}
              >
                {products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.status && product.status !== 'published'
                      ? `${product.name} (${enumLabel('publishStatus', product.status)})`
                      : product.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground @xl:col-span-1">
              {t('pricing.variantOptional')}
              <Select
                className="min-w-0"
                value={variantId}
                onChange={(event) => {
                  const nextVariantId = event.target.value;
                  setVariantId(nextVariantId);
                  if (!currencyTouchedRef.current) {
                    const matchedVariant = variants.find((v) => v.id === nextVariantId);
                    const matchedProduct = products.find((p) => p.id === productId);
                    setCurrency(
                      matchedVariant?.currency ||
                        matchedProduct?.currency ||
                        fallbackCurrency,
                    );
                  }
                }}
              >
                <option value="">
                  {t('pricing.allVariants')}
                </option>
                {variants.map((variant) => (
                  <option key={variant.id} value={variant.id}>
                    {variant.name} · {variant.sku}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('pricing.minQuantity')}
              <Input
                min="1"
                max="1000000"
                required
                step="1"
                type="number"
                value={minQuantity}
                onChange={(event) => setMinQuantity(event.target.value)}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('pricing.amountMinor')}
              <Input
                min="0"
                step={1 / 10 ** currencyFractionDigits(currency)}
                required
                type="number"
                value={priceAmount}
                onChange={(event) => setPriceAmount(event.target.value)}
              />
            </label>
            <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground @xl:col-span-1">
              {t('pricing.currency')}
              <CurrencySelect
                required
                value={currency}
                onValueChange={(nextCurrency) => {
                  currencyTouchedRef.current = true;
                  setCurrency(nextCurrency);
                }}
              />
              {productId ? (
                <span
                  className={
                    currencyMismatch
                      ? 'text-[11px] font-medium text-destructive'
                      : 'text-[11px] text-muted-foreground'
                  }
                  role={currencyMismatch ? 'alert' : undefined}
                >
                  {t('pricing.currencyFollowTarget', { currency: targetCurrency })}
                </span>
              ) : null}
            </label>
            <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground @xl:col-span-1">
              {t('pricing.validFrom')}
              <Input
                required
                type="datetime-local"
                value={validFrom}
                onChange={(event) => setValidFrom(event.target.value)}
              />
            </label>
            <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground @xl:col-span-1">
              {t('pricing.validUntilOptional')}
              <Input
                min={validFrom || undefined}
                type="datetime-local"
                value={validUntil}
                onChange={(event) => setValidUntil(event.target.value)}
              />
            </label>
          </div>
          <div>
            <Button disabled={!groupId || !productId} size="sm" type="submit">
              {t('pricing.saveRuleBtn')}
            </Button>
          </div>
        </form>
      </Card>
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent
          className="w-[min(94vw,30rem)] shadow-[var(--ac-shadow-md)]"
          data-testid="pricing-preview-dialog"
        >
          <DialogHeader className="px-5 py-3.5">
            <DialogTitle className="text-base">
              {t('pricing.previewHeading')}
            </DialogTitle>
          </DialogHeader>
          <div className="flex flex-1 flex-col gap-3.5 overflow-y-auto p-5">
            <DialogDescription className="rounded-[var(--ac-panel-radius)] border border-border bg-muted/35 px-3 py-2.5 leading-relaxed">
              {t('pricing.previewGuide')}
            </DialogDescription>
              <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                {t('pricing.groupLabel')}
                <Select
                  value={previewGroupId}
                  onChange={(event) => setPreviewGroupId(event.target.value)}
                >
                  <option value="">{t('pricing.publicBasePrices')}</option>
                  {groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                {t('pricing.product')}
                <Select
                  value={previewProductId}
                  onChange={(event) => setPreviewProductId(event.target.value)}
                >
                  {products.map((product) => (
                    <option key={product.id} value={product.id}>
                      {product.status && product.status !== 'published'
                        ? `${product.name} (${enumLabel('publishStatus', product.status)})`
                        : product.name}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                {t('pricing.variantOptional')}
                <Select
                  value={previewVariantId}
                  onChange={(event) => setPreviewVariantId(event.target.value)}
                >
                  <option value="">{t('pricing.allVariants')}</option>
                  {previewVariants.map((variant) => (
                    <option key={variant.id} value={variant.id}>
                      {variant.name} · {variant.sku}
                    </option>
                  ))}
                </Select>
              </label>
              <div className="flex flex-wrap items-end gap-2.5">
                <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs font-medium text-muted-foreground">
                  {t('pricing.quantity')}
                  <Input
                    min="1"
                    max="1000000"
                    step="1"
                    type="number"
                    value={quoteQuantity}
                    onChange={(event) => setQuoteQuantity(event.target.value)}
                  />
                </label>
                <Button
                  disabled={!previewProductId || previewing}
                  type="button"
                  onClick={() => void previewQuote()}
                >
                  {t('pricing.previewBtn')}
                </Button>
              </div>
              {previewError ? (
                <div
                  className="flex flex-col gap-1 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
                  data-testid="pricing-preview-error"
                  role="alert"
                >
                  <strong className="font-semibold">{previewError}</strong>
                  <span className="text-[11px] text-muted-foreground">
                    {t('pricing.previewErrorHint')}
                  </span>
                </div>
              ) : null}
              {quote ? (
                <output className="rounded-[var(--ac-panel-radius)] border border-border bg-muted/40 px-3 py-2 text-xs font-medium text-foreground tabular-nums">
                  {quote.items
                    .map((item) =>
                      t('pricing.quoteLine', {
                        unit: formatMoney(item.unitPriceAmount, item.currency, locale),
                        total: formatMoney(item.lineTotalAmount, item.currency, locale),
                      }),
                    )
                    .join('; ')}
                </output>
              ) : null}
            </div>
        </DialogContent>
      </Dialog>
      <div className="flex flex-col gap-2">
        <h2 className="m-0 px-3 text-sm font-semibold text-foreground sm:px-0">{t('pricing.rulesHeading')}</h2>
        {rules.length ? (
          <>
          <ul className="m-0 flex list-none flex-col divide-y divide-border border-y border-border bg-card p-0 sm:border">
            {pagedRules.map((rule) => (
              <li className="flex flex-col gap-2 p-3.5" key={rule.id}>
                <strong className="text-sm font-semibold text-foreground">
                  {rule.productName}
                  {rule.variantName ? ` / ${rule.variantName}` : ''}
                </strong>
                <p className="m-0 text-xs font-medium text-foreground tabular-nums">
                  {t('pricing.ruleThreshold', {
                    qty: rule.minQuantity,
                    price: formatMoney(rule.priceAmount, rule.currency, locale),
                  })}
                </p>
                <p className="m-0 text-xs text-muted-foreground tabular-nums">
                  {t('pricing.validFromLabel')}
                  {formatDateTime(rule.validFrom, locale, timeZone)}
                  {rule.validUntil
                    ? `${t('pricing.validUntilJoiner')}${formatDateTime(rule.validUntil, locale, timeZone)}`
                    : ''}
                </p>
                <div>
                  <Button disabled={removingRuleId === rule.id} size="sm" type="button" variant="outline" onClick={() => void removeRule(rule.id)}>
                    {t('pricing.deleteRuleBtn')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <PaginationBar {...rulePaginationProps} />
          </>
        ) : (
          <MobileInlineEmpty
            title={t('pricing.emptyRules')}
          />
        )}
      </div>
      {message ? (
        <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
          {message}
        </p>
      ) : null}
    </section>
  );
}
