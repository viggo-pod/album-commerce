import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { appPaths } from "@album-commerce/contracts";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { ImageLightbox } from "@/components/ui/image-lightbox.js";
import { Input, Textarea } from "@/components/ui/input.js";
import { ProductBasicFields } from "@/components/product-basic-fields.js";
import { SearchInput } from "@/components/search-input.js";
import { Select } from "@/components/ui/select.js";
import { TaxonomyChecklistWithAdd, TaxonomySelectWithAdd } from "@/components/select-with-add.js";
import { showToast } from "@/components/ui/toast.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { formatMajorAmount, parseMajorAmount, reformatMajorDecimal, sanitizeDecimalInput } from "@/lib/locale-format.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { enumLabel, useI18n, usePublicSettings } from "@/design-system.js";
import { useDebouncedValue } from "@/state/useDebouncedValue.js";
import { usePayloadIdempotencyKey } from "@/state/useIdempotencyKey.js";
import {
  buildArrivalPublishMessage,
  extractProductMediaId,
  type AdminProductDetail,
  type AdminTaxonomy,
  type AdminMedia,
  type ArrivalPublishResponse,
} from "./shared.js";

interface GuidedVariantRow {
  name: string;
  sku: string;
  itemNumber?: string;
  specification: string;
  price: string;
  currency?: string;
  availability: string;
  minOrderQuantity?: number;
  mixBatchRule?: string;
}

function parseGuidedVariants(variantJson: string, currency: string): GuidedVariantRow[] | null {
  if (!variantJson.trim()) return [];
  try {
    const parsed = JSON.parse(variantJson) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.map((item) => {
      const record = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
      const rowCurrency =
        typeof record.currency === 'string' && record.currency
          ? record.currency
          : currency;
      return {
        name: typeof record.name === 'string' ? record.name : '',
        sku: typeof record.sku === 'string' ? record.sku : '',
        ...(typeof record.itemNumber === 'string' && record.itemNumber
          ? { itemNumber: record.itemNumber }
          : {}),
        specification: typeof record.specification === 'string' ? record.specification : '',
        price:
          typeof record.priceAmount === 'number'
            ? formatMajorAmount(record.priceAmount, rowCurrency)
            : '',
        ...(typeof record.currency === 'string' && record.currency
          ? { currency: record.currency }
          : {}),
        availability:
          typeof record.availability === 'string' ? record.availability : 'available',
        ...(typeof record.minOrderQuantity === 'number'
          ? { minOrderQuantity: record.minOrderQuantity }
          : {}),
        ...(typeof record.mixBatchRule === 'string' && record.mixBatchRule
          ? { mixBatchRule: record.mixBatchRule }
          : {}),
      };
    });
  } catch {
    return null;
  }
}

function serializeGuidedVariants(rows: GuidedVariantRow[], currency: string): string {
  if (!rows.length) return '';
  return JSON.stringify(
    rows.map((row) => ({
      name: row.name,
      sku: row.sku,
      ...(row.itemNumber !== undefined ? { itemNumber: row.itemNumber } : {}),
      ...(row.specification.trim() ? { specification: row.specification.trim() } : {}),
      ...(row.price.trim() && Number.isFinite(Number(row.price.trim()))
        ? {
            priceAmount: parseMajorAmount(row.price, row.currency || currency),
            currency: row.currency || currency,
          }
        : {}),
      availability: row.availability || 'available',
      ...(row.minOrderQuantity !== undefined
        ? { minOrderQuantity: row.minOrderQuantity }
        : {}),
      ...(row.mixBatchRule !== undefined ? { mixBatchRule: row.mixBatchRule } : {}),
    })),
    null,
    2,
  );
}

/** 主币种切换时同步更新跟随主币种的引导变体币种与价格精度，保留手动指定的跨币种变体。 */
export function applyCurrencyChangeToVariantJson(
  variantJson: string,
  previousCurrency: string,
  nextCurrency: string,
): string | null {
  const rows = parseGuidedVariants(variantJson, previousCurrency);
  if (rows === null || rows.length === 0) return null;
  const updatedRows = rows.map((row) => {
    // 仅当变体未显式设定币种或沿用上一主币种时随主币种切换，避免已落库默认币种阻塞保存
    if (row.currency && row.currency !== previousCurrency) {
      return row;
    }
    const reformatted = reformatMajorDecimal(row.price, nextCurrency);
    return {
      ...row,
      currency: nextCurrency,
      ...(reformatted !== null ? { price: reformatted } : {}),
    };
  });
  return serializeGuidedVariants(updatedRows, nextCurrency);
}

export function AdminProductEditorPage() {
  const { t } = useI18n();
  const { defaultCurrency } = usePublicSettings();
  const navigate = useNavigate();
  const { id } = useParams<{ id?: string }>();
  const [searchParams] = useSearchParams();
  const isCreateMode = !id;
  const initialCreateName = isCreateMode ? (searchParams.get('name') ?? '') : '';
  const createIdem = usePayloadIdempotencyKey();
  const [product, setProduct] = useState<AdminProductDetail | null>(null);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const coverSelectId = useId();
  const [media, setMedia] = useState<AdminMedia[]>([]);
  const [knownMedia, setKnownMedia] = useState<Record<string, AdminMedia>>({});
  const [name, setName] = useState(initialCreateName);
  const [summary, setSummary] = useState('');
  const [description, setDescription] = useState('');
  const [specification, setSpecification] = useState('');
  const [itemNumber, setItemNumber] = useState('');
  const [sku, setSku] = useState('');
  const [coverLightboxOpen, setCoverLightboxOpen] = useState(false);
  const [brandId, setBrandId] = useState('');
  const [minOrderQuantity, setMinOrderQuantity] = useState('1');
  const [mixBatchRule, setMixBatchRule] = useState('');
  const [variantJson, setVariantJson] = useState('');
  const [guidedVariantDrafts, setGuidedVariantDrafts] = useState<GuidedVariantRow[] | null>([]);
  const [variantMode, setVariantMode] = useState<'guided' | 'json'>('guided');
  const [mediaQuery, setMediaQuery] = useState('');
  const [debouncedMediaQuery, flushMediaQuery, mediaQueryRevision] = useDebouncedValue(mediaQuery, 600);
  const didInitMediaSearchRef = useRef(false);
  const trimmedMediaQuery = debouncedMediaQuery.trim().toLowerCase();
  const filteredMedia = trimmedMediaQuery
    ? media.filter((item) => item.originalName.toLowerCase().includes(trimmedMediaQuery))
    : media;
  const {
    setPage: setMediaPage,
    pagedItems: pagedMedia,
    paginationProps: mediaPaginationProps,
  } = useListPagination(filteredMedia, 24);
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState(() => defaultCurrency || 'AUD');
  const currencyTouchedRef = useRef(false);
  const [availability, setAvailability] = useState('available');
  const [coverMediaId, setCoverMediaId] = useState('');
  const [selectedMedia, setSelectedMedia] = useState<string[]>([]);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [categories, setCategories] = useState<AdminTaxonomy[]>([]);
  const [tags, setTags] = useState<AdminTaxonomy[]>([]);
  const [brands, setBrands] = useState<AdminTaxonomy[]>([]);
  const [notifySubscribers, setNotifySubscribers] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [statusUpdating, setStatusUpdating] = useState(false);

  useEffect(() => {
    if (isCreateMode && defaultCurrency && !currencyTouchedRef.current) {
      setCurrency(defaultCurrency);
    }
  }, [defaultCurrency, isCreateMode]);

  useEffect(() => {
    if (!isCreateMode) return;
    setName(searchParams.get('name') ?? '');
  }, [id, isCreateMode, searchParams]);

  useEffect(() => {
    let active = true;
    setMessage(null);
    setCatalogLoaded(false);
    const sharedRequests = Promise.all([
      adminApiGateway.getMediaList<AdminMedia[]>(),
      adminApiGateway.getCategories<AdminTaxonomy[]>(),
      adminApiGateway.getTags<AdminTaxonomy[]>(),
      adminApiGateway.getBrands<AdminTaxonomy[]>(),
    ]);

    if (isCreateMode) {
      setProduct(null);
      setSummary('');
      setDescription('');
      setSpecification('');
      setItemNumber('');
      setSku('');
      setBrandId('');
      setMinOrderQuantity('1');
      setMixBatchRule('');
      setVariantJson('');
      setPrice('');
      currencyTouchedRef.current = false;
      setCurrency(defaultCurrency || 'AUD');
      setAvailability('available');
      setCoverMediaId('');
      setSelectedMedia([]);
      setSelectedCategories([]);
      setSelectedTags([]);
      void sharedRequests
        .then(([loadedMedia, loadedCategories, loadedTags, loadedBrands]) => {
          if (!active) return;
          const readyMedia = loadedMedia
            .filter((item) => item.processingStatus === 'ready')
            .reverse();
          setMedia(readyMedia);
          setKnownMedia(
            Object.fromEntries(readyMedia.map((item) => [item.id, item])),
          );
          setCategories(loadedCategories);
          setTags(loadedTags);
          setBrands(loadedBrands);
          setCatalogLoaded(true);
        })
        .catch((error) => {
          if (!active) return;
          setMessage(
            error instanceof Error
              ? error.message
              : t('admin.productEditor.loadFailed'),
          );
        });
      return () => {
        active = false;
      };
    }

    void Promise.all([
      adminApiGateway.get<AdminProductDetail>(adminApiGateway.paths.product(id)),
      sharedRequests,
    ])
      .then(
        ([
          loaded,
          [loadedMedia, loadedCategories, loadedTags, loadedBrands],
        ]) => {
          if (!active) return;
          setProduct(loaded);
          const readyMedia = loadedMedia
            .filter((item) => item.processingStatus === 'ready')
            .reverse();
          setMedia(readyMedia);
          setKnownMedia(
            Object.fromEntries(readyMedia.map((item) => [item.id, item])),
          );
          setCategories(loadedCategories);
          setTags(loadedTags);
          setBrands(loadedBrands);
          setName(loaded.name);
          setSummary(loaded.summary ?? '');
          setDescription(loaded.description);
          setSpecification(loaded.specification ?? '');
          setItemNumber(loaded.itemNumber ?? '');
          setSku(loaded.sku ?? '');
          setBrandId(loaded.brandId ?? '');
          setMinOrderQuantity(String(loaded.minOrderQuantity ?? 1));
          setMixBatchRule(loaded.mixBatchRule ?? '');
          // 剔除数据库只读元数据字段，避免 PATCH 严格校验报错
          const nextVariantJson = loaded.variants.length
            ? JSON.stringify(
                loaded.variants.map((item) => ({
                  name: item.name,
                  sku: item.sku,
                  ...(item.itemNumber !== undefined ? { itemNumber: item.itemNumber } : {}),
                  ...(item.specification !== undefined
                    ? { specification: item.specification }
                    : {}),
                  ...(item.priceAmount !== undefined
                    ? { priceAmount: item.priceAmount }
                    : {}),
                  ...(item.currency ? { currency: item.currency } : {}),
                  ...(item.availability ? { availability: item.availability } : {}),
                  ...(item.minOrderQuantity !== undefined
                    ? { minOrderQuantity: item.minOrderQuantity }
                    : {}),
                  ...(item.mixBatchRule !== undefined
                    ? { mixBatchRule: item.mixBatchRule }
                    : {}),
                })),
                null,
                2,
              )
            : '';
          const loadedCurrency = loaded.currency || defaultCurrency || 'AUD';
          setVariantJson(nextVariantJson);
          setGuidedVariantDrafts(
            nextVariantJson
              ? parseGuidedVariants(nextVariantJson, loadedCurrency)
              : [],
          );
          setPrice(
            loaded.priceAmount === null
              ? ''
              : formatMajorAmount(loaded.priceAmount, loaded.currency),
          );
          setCurrency(loaded.currency || defaultCurrency || 'AUD');
          setAvailability(loaded.availability ?? 'available');
          setCoverMediaId(loaded.coverMediaId ?? '');
          setSelectedMedia(
            loaded.media.map(extractProductMediaId).filter(Boolean),
          );
          setSelectedCategories(loaded.categories.map((item) => item.id));
          setSelectedTags(loaded.tags.map((item) => item.id));
          setCatalogLoaded(true);
        },
      )
      .catch((error) => {
        if (!active) return;
        setMessage(
          error instanceof Error
            ? error.message
            : t('admin.productEditor.loadFailed'),
        );
      });
    return () => {
      active = false;
    };
  }, [id, isCreateMode, t]);

  // 点击媒体搜索图标或回车提交时向服务端重新拉取匹配媒体
  useEffect(() => {
    if (!didInitMediaSearchRef.current) {
      didInitMediaSearchRef.current = true;
      return;
    }
    const trimmed = debouncedMediaQuery.trim();
    const controller = new AbortController();
    void adminApiGateway
      .getMediaList<AdminMedia[]>(
        trimmed ? new URLSearchParams({ q: trimmed }) : undefined,
        { signal: controller.signal },
      )
      .then((loadedMedia) => {
        if (controller.signal.aborted) return;
        const readyMedia = loadedMedia
          .filter((item) => item.processingStatus === 'ready')
          .reverse();
        setMedia(readyMedia);
        setKnownMedia((current) => ({
          ...current,
          ...Object.fromEntries(readyMedia.map((item) => [item.id, item])),
        }));
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
    };
  }, [debouncedMediaQuery, mediaQueryRevision]);

  function buildProductPayload() {
    const effectiveCurrency = currency || product?.currency || defaultCurrency || 'AUD';
    const mediaIdsSet = new Set(selectedMedia.filter(Boolean));
    // 后端校验要求 coverMediaId 必须同时出现在 mediaIds 中
    if (coverMediaId) {
      mediaIdsSet.add(coverMediaId);
    }
    return {
      name: name.trim(),
      summary: summary || null,
      description,
      specification: specification || null,
      itemNumber: itemNumber || null,
      sku: sku || null,
      brandId: brandId || null,
      minOrderQuantity: Number(minOrderQuantity),
      mixBatchRule: mixBatchRule || null,
      variants: variantJson.trim()
        ? (JSON.parse(variantJson) as Array<Record<string, unknown>>).map(
            (item) => ({
              name: item.name,
              sku: item.sku,
              ...(item.itemNumber !== undefined ? { itemNumber: item.itemNumber } : {}),
              ...(item.specification !== undefined
                ? { specification: item.specification }
                : {}),
              // priceAmount 允许传 null 清空价格，其余非空约束字段仅在非 nullish 时透传
              ...(item.priceAmount !== undefined ? { priceAmount: item.priceAmount } : {}),
              ...(item.currency != null ? { currency: item.currency } : {}),
              ...(item.availability != null
                ? { availability: item.availability }
                : {}),
              ...(item.minOrderQuantity != null
                ? { minOrderQuantity: item.minOrderQuantity }
                : {}),
              ...(item.mixBatchRule !== undefined ? { mixBatchRule: item.mixBatchRule } : {}),
            }),
          )
        : [],
      priceAmount: price.trim()
        ? parseMajorAmount(price, effectiveCurrency)
        : null,
      availability,
      currency: effectiveCurrency,
      coverMediaId: coverMediaId || null,
      mediaIds: Array.from(mediaIdsSet),
      categoryIds: selectedCategories,
      tagIds: selectedTags,
    };
  }

  async function persistProduct() {
    if (!id) return;
    await adminApiGateway.patch(adminApiGateway.paths.product(id), buildProductPayload());
  }

  async function createProduct(andPublish = false) {
    if (submitting) return;
    setMessage(null);
    setSubmitting(true);
    try {
      const payload = buildProductPayload();
      const created = await adminApiGateway.postIdempotent<{ id: string }>(
        adminApiGateway.paths.products,
        payload,
        createIdem.getKey(payload),
      );
      createIdem.reset();
      if (andPublish) {
        const result = await adminApiGateway.postEnvelope<ArrivalPublishResponse>(
          adminApiGateway.paths.productAction(created.id, 'publish'),
          { notifyMode: notifySubscribers ? 'auto' : 'silent' },
        );
        showToast(
          buildArrivalPublishMessage(
            'product',
            t('admin.products.published'),
            result,
            t,
          ),
        );
      } else {
        showToast(t('admin.products.created'));
      }
      navigate(appPaths.adminProductEdit(created.id), { replace: true });
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('admin.products.createFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setSubmitting(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isCreateMode) {
      await createProduct(false);
      return;
    }
    setMessage(null);
    setSubmitting(true);
    try {
      await persistProduct();
      showToast(t('admin.productEditor.saved'));
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('admin.productEditor.saveFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setSubmitting(false);
    }
  }

  async function changeProductStatus(
    action: 'publish' | 'archive' | 'draft' | 'restore',
  ) {
    if (!id || statusUpdating) return;
    setStatusUpdating(true);
    try {
      if (action === 'publish') {
        await persistProduct();
      }
      const result = await adminApiGateway.postEnvelope<ArrivalPublishResponse>(
        adminApiGateway.paths.productAction(id, action),
        action === 'publish'
          ? { notifyMode: notifySubscribers ? 'auto' : 'silent' }
          : undefined,
      );
      setMessage(null);
      const returnedStatus =
        result?.data &&
        typeof result.data === 'object' &&
        'status' in result.data
          ? (result.data as { status?: unknown }).status
          : undefined;
      const nextStatus =
        returnedStatus === 'draft' ||
        returnedStatus === 'published' ||
        returnedStatus === 'archived'
          ? returnedStatus
          : action === 'publish'
            ? 'published'
            : action === 'archive'
              ? 'archived'
              : 'draft';
      setProduct((current) => (current ? { ...current, status: nextStatus } : current));
      const baseMsg =
        action === 'publish'
          ? t('admin.products.published')
          : action === 'archive'
            ? t('admin.products.archived')
            : action === 'draft'
              ? t('admin.products.revertedToDraft')
              : t('admin.products.restored');
      const msg =
        action === 'publish'
          ? buildArrivalPublishMessage('product', baseMsg, result, t)
          : baseMsg;
      showToast(msg);
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : t('admin.productEditor.saveFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setStatusUpdating(false);
    }
  }

  if (isCreateMode ? !catalogLoaded : !product)
    return (
      <section className="@container flex flex-col gap-3">
        {message ? (
          <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
            {message}
          </p>
        ) : null}
        {!message ? (
          <MobileInlineLoading
            label={t('admin.productEditor.loading')}
            variant="form"
          />
        ) : null}
      </section>
    );
  const productCurrency = currency || product?.currency || defaultCurrency || 'AUD';
  const parsedVariants = parseGuidedVariants(variantJson, productCurrency);
  const guidedVariants =
    variantMode === 'guided' ? guidedVariantDrafts : parsedVariants;
  const hasMultiVariants = Boolean(guidedVariants && guidedVariants.length > 1);
  const lowestVariantPrice = (() => {
    if (!hasMultiVariants || !guidedVariants) return price;
    let minMinor: number | null = null;
    for (const row of guidedVariants) {
      if (!row.price.trim()) continue;
      const minor = parseMajorAmount(row.price, row.currency || productCurrency);
      if (minMinor === null || minor < minMinor) minMinor = minor;
    }
    return minMinor === null ? '' : formatMajorAmount(minMinor, productCurrency);
  })();
  const selectedCoverMedia = coverMediaId
    ? knownMedia[coverMediaId] ??
      media.find((item) => item.id === coverMediaId) ??
      null
    : null;
  const coverMediaOptions =
    selectedCoverMedia && !media.some((item) => item.id === selectedCoverMedia.id)
      ? [selectedCoverMedia, ...media]
      : media;

  function updateGuidedVariants(nextRows: GuidedVariantRow[]) {
    setGuidedVariantDrafts(nextRows);
    setVariantJson(serializeGuidedVariants(nextRows, productCurrency));
  }

  function handleTopPriceChange(nextPrice: string) {
    setPrice(nextPrice);
    if (variantMode === 'guided' && guidedVariantDrafts && guidedVariantDrafts.length === 1) {
      const onlyVariant = guidedVariantDrafts[0];
      if (onlyVariant) {
        updateGuidedVariants([{ ...onlyVariant, price: nextPrice }]);
      }
    }
  }

  function handleCurrencyChange(nextCurrency: string) {
    currencyTouchedRef.current = true;
    setCurrency(nextCurrency);
    const nextMainPrice = reformatMajorDecimal(price, nextCurrency);
    if (nextMainPrice !== null) {
      setPrice(nextMainPrice);
    }
    if (variantMode === 'guided') {
      const nextVariantJson = applyCurrencyChangeToVariantJson(
        variantJson,
        productCurrency,
        nextCurrency,
      );
      if (nextVariantJson !== null) {
        setVariantJson(nextVariantJson);
        setGuidedVariantDrafts(parseGuidedVariants(nextVariantJson, nextCurrency));
      }
    }
  }

  return (
    <section className="@container flex flex-col gap-3">
      <Card className="p-2.5 sm:p-3.5">
        <form className="flex flex-col gap-3" onSubmit={save}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <strong className="truncate text-xs font-semibold text-foreground sm:text-sm">
                {isCreateMode ? name.trim() || t('admin.nav.createProduct') : product?.name}
              </strong>
              <Badge
                className="shrink-0 whitespace-nowrap"
                variant={!isCreateMode && product?.status === 'published' ? 'brand' : 'secondary'}
              >
                {isCreateMode
                  ? t('admin.productEditor.newDraftBadge')
                  : enumLabel('publishStatus', product?.status ?? 'draft')}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              {isCreateMode ? (
                <>
                  <Button disabled={submitting} size="sm" type="submit">
                    {t('admin.productEditor.createSaveBtn')}
                  </Button>
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <input
                      checked={notifySubscribers}
                      type="checkbox"
                      onChange={(event) =>
                        setNotifySubscribers(event.currentTarget.checked)
                      }
                    />
                    {t('admin.products.notifySubscribers')}
                  </label>
                  <Button
                    disabled={submitting}
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => void createProduct(true)}
                  >
                    {t('admin.productEditor.createPublishBtn')}
                  </Button>
                </>
              ) : (
                <>
                  <Button disabled={submitting} size="sm" type="submit">
                    {t('admin.productEditor.saveBtn')}
                  </Button>
                  {product?.status === 'draft' ? (
                    <>
                      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <input
                          checked={notifySubscribers}
                          type="checkbox"
                          onChange={(event) =>
                            setNotifySubscribers(event.currentTarget.checked)
                          }
                        />
                        {t('admin.products.notifySubscribers')}
                      </label>
                      <Button
                        disabled={statusUpdating}
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() => void changeProductStatus('publish')}
                      >
                        {t('admin.productEditor.publishBtn')}
                      </Button>
                    </>
                  ) : product?.status === 'published' ? (
                    <>
                      <Button disabled={statusUpdating} size="sm" type="button" variant="outline" onClick={() => void changeProductStatus('draft')}>
                        {t('admin.products.toDraftBtn')}
                      </Button>
                      <Button disabled={statusUpdating} size="sm" type="button" variant="outline" onClick={() => void changeProductStatus('archive')}>
                        {t('admin.productEditor.archiveBtn')}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button disabled={statusUpdating} size="sm" type="button" variant="outline" onClick={() => void changeProductStatus('draft')}>
                        {t('admin.products.toDraftBtn')}
                      </Button>
                      <Button disabled={statusUpdating} size="sm" type="button" variant="outline" onClick={() => void changeProductStatus('restore')}>
                        {t('admin.productEditor.restoreBtn')}
                      </Button>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
          {message ? (
            <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
              {message}
            </p>
          ) : null}
          <ProductBasicFields
            availability={availability}
            brandField={
              <TaxonomySelectWithAdd
                addLabel={t('admin.products.createBrand')}
                createdToastMessage={t('admin.products.taxonomySaved')}
                emptyOptionLabel={t('admin.productEditor.noBrand')}
                inputPlaceholder={t('admin.products.newTaxonomyPlaceholder')}
                items={brands}
                kind="brand"
                label={t('admin.productEditor.brand')}
                value={brandId}
                onCreated={(created) =>
                  setBrands((current) => [...current, created])
                }
                onValueChange={setBrandId}
              />
            }
            currency={productCurrency}
            itemNumber={itemNumber}
            minOrderQuantity={minOrderQuantity}
            mixBatchRule={mixBatchRule}
            name={name}
            price={hasMultiVariants ? lowestVariantPrice : price}
            priceHint={
              hasMultiVariants ? t('admin.productEditor.priceFromVariantsHint') : undefined
            }
            priceReadOnly={hasMultiVariants}
            sku={sku}
            summary={summary}
            trailingFields={
              <div className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                <label htmlFor={coverSelectId}>{t('admin.productEditor.coverImage')}</label>
                <Select
                  id={coverSelectId}
                  value={coverMediaId}
                  onChange={(event) => setCoverMediaId(event.target.value)}
                >
                  <option value="">{t('admin.productEditor.noCover')}</option>
                  {coverMediaOptions.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.originalName}
                    </option>
                  ))}
                </Select>
                {selectedCoverMedia && selectedCoverMedia.kind !== 'video' ? (
                  <span className="mt-1 inline-flex items-center gap-2 text-[11px] text-muted-foreground">
                    <button
                      aria-label={selectedCoverMedia.originalName}
                      className="size-8 shrink-0 cursor-zoom-in overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-transparent p-0"
                      type="button"
                      onClick={() => setCoverLightboxOpen(true)}
                    >
                      <img
                        alt={selectedCoverMedia.originalName}
                        className="size-full object-cover"
                        src={adminApiGateway.paths.mediaPreview(selectedCoverMedia.id, 'thumbnail')}
                      />
                    </button>
                    <span className="truncate">{selectedCoverMedia.originalName}</span>
                  </span>
                ) : null}
              </div>
            }
            onAvailabilityChange={setAvailability}
            onCurrencyChange={handleCurrencyChange}
            onItemNumberChange={setItemNumber}
            onMinOrderQuantityChange={setMinOrderQuantity}
            onMixBatchRuleChange={setMixBatchRule}
            onNameChange={setName}
            onPriceChange={handleTopPriceChange}
            onSkuChange={setSku}
            onSummaryChange={setSummary}
          />
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('admin.productEditor.description')}
            <Textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('admin.productEditor.specification')}
            <Textarea
              value={specification}
              onChange={(event) => setSpecification(event.target.value)}
            />
          </label>
          <fieldset className="m-0 flex min-w-0 max-w-full flex-col gap-2.5 overflow-hidden rounded-[var(--ac-panel-radius)] border border-border p-3">
            <legend className="px-1 text-xs font-semibold text-foreground">
              {variantMode === 'guided' && guidedVariants !== null
                ? t('admin.productEditor.variantsGuide')
                : t('admin.productEditor.variantsJson')}
            </legend>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                disabled={variantMode === 'json' && parsedVariants === null}
                size="sm"
                type="button"
                variant="outline"
                onClick={() => {
                  if (variantMode === 'guided') {
                    setVariantMode('json');
                    return;
                  }
                  setGuidedVariantDrafts(parseGuidedVariants(variantJson, productCurrency));
                  setVariantMode('guided');
                }}
              >
                {variantMode === 'guided' && guidedVariants !== null
                  ? t('admin.productEditor.editJson')
                  : t('admin.productEditor.editGuided')}
              </Button>
            </div>
            {variantMode === 'guided' && guidedVariants !== null ? (
              <div className="flex flex-col gap-2.5">
                {guidedVariants.map((row, index) => (
                  <div
                    className="grid grid-cols-2 gap-2 rounded-[var(--ac-panel-radius)] border border-border bg-muted/20 p-2.5 [&>*]:min-w-0 @lg:grid-cols-[1fr_1fr_0.8fr_0.9fr_auto]"
                    key={index}
                  >
                    <Input
                      aria-label={t('admin.productEditor.variantName')}
                      maxLength={200}
                      placeholder={t('admin.productEditor.variantName')}
                      value={row.name}
                      onChange={(event) => {
                        const next = guidedVariants.map((item, idx) =>
                          idx === index ? { ...item, name: event.target.value } : item,
                        );
                        updateGuidedVariants(next);
                      }}
                    />
                    <Input
                      aria-label={t('admin.products.skuPlaceholder')}
                      maxLength={100}
                      placeholder={t('admin.products.skuPlaceholder')}
                      value={row.sku}
                      onChange={(event) => {
                        const next = guidedVariants.map((item, idx) =>
                          idx === index ? { ...item, sku: event.target.value } : item,
                        );
                        updateGuidedVariants(next);
                      }}
                    />
                    <Input
                      aria-label={t('admin.productEditor.variantPrice')}
                      inputMode="decimal"
                      pattern="^\d*(\.\d*)?$"
                      placeholder={t('admin.productEditor.variantPrice')}
                      type="text"
                      value={row.price}
                      onChange={(event) => {
                        const nextPrice = sanitizeDecimalInput(event.target.value);
                        const next = guidedVariants.map((item, idx) =>
                          idx === index ? { ...item, price: nextPrice } : item,
                        );
                        updateGuidedVariants(next);
                        if (next.length === 1 && index === 0) {
                          setPrice(nextPrice);
                        }
                      }}
                    />
                    <Select
                      className="min-w-0"
                      aria-label={t('admin.productEditor.availability')}
                      value={row.availability}
                      onChange={(event) => {
                        const next = guidedVariants.map((item, idx) =>
                          idx === index
                            ? { ...item, availability: event.target.value }
                            : item,
                        );
                        updateGuidedVariants(next);
                      }}
                    >
                      <option value="available">{t('admin.productEditor.availAvailable')}</option>
                      <option value="limited">{t('admin.productEditor.availLimited')}</option>
                      <option value="out_of_stock">{t('admin.productEditor.availOutOfStock')}</option>
                      <option value="contact_for_price">{t('admin.productEditor.availContact')}</option>
                    </Select>
                    <Button
                      className="col-span-2 justify-self-end @lg:col-span-1 @lg:justify-self-auto"
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        const next = guidedVariants.filter((_, idx) => idx !== index);
                        updateGuidedVariants(next);
                        if (next.length === 1 && next[0]) {
                          setPrice(next[0].price);
                        }
                      }}
                    >
                      {t('admin.productEditor.removeVariant')}
                    </Button>
                  </div>
                ))}
                <div>
                  <Button
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const next = [
                        ...guidedVariants,
                        {
                          name: '',
                          sku: '',
                          specification: '',
                          price: '',
                          availability: 'available',
                        },
                      ];
                      updateGuidedVariants(next);
                    }}
                  >
                    {t('admin.productEditor.addVariant')}
                  </Button>
                </div>
              </div>
            ) : (
              <Textarea
                aria-label={t('admin.productEditor.variantsJson')}
                placeholder='[{"name":"Variant","sku":"SKU-01","specification":"Spec"}]'
                value={variantJson}
                onChange={(event) => setVariantJson(event.target.value)}
              />
            )}
          </fieldset>
          <fieldset className="m-0 flex min-w-0 max-w-full flex-col gap-2 overflow-hidden rounded-[var(--ac-panel-radius)] border border-border p-3">
            <legend className="px-1 text-xs font-semibold text-foreground">{t('admin.productEditor.productImages')}</legend>
            <SearchInput
              ariaLabel={t('admin.productEditor.mediaSearchPlaceholder')}
              className="max-w-xs"
              placeholder={t('admin.productEditor.mediaSearchPlaceholder')}
              value={mediaQuery}
              onChange={(nextQuery) => {
                setMediaQuery(nextQuery);
                setMediaPage(1);
              }}
              onSearch={() => {
                flushMediaQuery();
                setMediaPage(1);
              }}
            />
            <div className="grid grid-cols-1 gap-2 @lg:grid-cols-2">
              {pagedMedia.map((item) => (
                <label className="flex min-h-11 min-w-0 max-w-full items-center gap-2.5 rounded-[var(--ac-panel-radius)] border border-border bg-muted/25 p-2 text-xs text-foreground" key={item.id}>
                  <input
                    checked={selectedMedia.includes(item.id)}
                    className="size-4 accent-primary"
                    type="checkbox"
                    onChange={() =>
                      setSelectedMedia((current) =>
                        current.includes(item.id)
                          ? current.filter((value) => value !== item.id)
                          : [...current, item.id],
                      )
                    }
                  />
                  {item.kind === 'video' ? (
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-[var(--ac-panel-radius)] bg-muted text-xs" aria-hidden="true">
                      ▶
                    </span>
                  ) : (
                    <span className="aspect-square size-10 shrink-0 overflow-hidden rounded-[var(--ac-panel-radius)] bg-muted">
                      <img
                        alt=""
                        className="size-full object-cover"
                        loading="lazy"
                        src={adminApiGateway.paths.mediaPreview(item.id, 'thumbnail')}
                      />
                    </span>
                  )}
                  <span className="min-w-0 truncate">{item.originalName}</span>
                </label>
              ))}
            </div>
            <PaginationBar {...mediaPaginationProps} />
          </fieldset>
          <TaxonomyChecklistWithAdd
            addLabel={t('admin.products.createCategory')}
            createdToastMessage={t('admin.products.taxonomySaved')}
            inputPlaceholder={t('admin.products.newTaxonomyPlaceholder')}
            items={categories}
            kind="category"
            legend={t('admin.productEditor.categories')}
            selectedIds={selectedCategories}
            onCreated={(created) =>
              setCategories((current) => [...current, created])
            }
            onToggleId={(catId) =>
              setSelectedCategories((current) =>
                current.includes(catId)
                  ? current.filter((value) => value !== catId)
                  : [...current, catId],
              )
            }
          />
          <TaxonomyChecklistWithAdd
            addLabel={t('admin.products.createTag')}
            createdToastMessage={t('admin.products.taxonomySaved')}
            inputPlaceholder={t('admin.products.newTaxonomyPlaceholder')}
            items={tags}
            kind="tag"
            legend={t('admin.productEditor.tags')}
            selectedIds={selectedTags}
            onCreated={(created) => setTags((current) => [...current, created])}
            onToggleId={(nextTagId) =>
              setSelectedTags((current) =>
                current.includes(nextTagId)
                  ? current.filter((value) => value !== nextTagId)
                  : [...current, nextTagId],
              )
            }
          />
        </form>
      </Card>
      <ImageLightbox
        alt={selectedCoverMedia?.originalName ?? ''}
        closeLabel={t('common.close')}
        open={coverLightboxOpen && Boolean(selectedCoverMedia && selectedCoverMedia.kind !== 'video')}
        src={
          selectedCoverMedia && selectedCoverMedia.kind !== 'video'
            ? adminApiGateway.paths.mediaPreview(selectedCoverMedia.id, 'medium')
            : null
        }
        testId="admin-product-cover-lightbox"
        title={t('admin.productEditor.coverImage')}
        onOpenChange={setCoverLightboxOpen}
      />
    </section>
  );
}
export default AdminProductEditorPage;
