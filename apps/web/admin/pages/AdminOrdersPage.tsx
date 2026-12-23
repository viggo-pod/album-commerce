import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Download } from "lucide-react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { CurrencySelect } from "@/components/currency-select.js";
import { FilterCard } from "@/components/filter-card.js";
import { SearchInput } from "@/components/search-input.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer.js";
import { Input } from "@/components/ui/input.js";
import { Select } from "@/components/ui/select.js";
import { showToast } from "@/components/ui/toast.js";
import { useConfirm } from "@/components/ui/confirm-dialog.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import {
  currencyFractionDigits,
  formatDateTime,
  formatMajorAmount,
  parseMajorAmount,
} from "@/lib/locale-format.js";
import { MobileInlineEmpty } from "@/components/mobile-inline-empty.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { useI18n, usePublicSettings } from "@/design-system.js";
import { useDebouncedValue } from "@/state/useDebouncedValue.js";
import { usePayloadIdempotencyKey } from "@/state/useIdempotencyKey.js";
import { usePendingKey } from "@/state/usePendingKey.js";
import { type AdminOrder, type AdminCoupon, type AdminOrderDetail } from "./shared.js";

export function AdminOrdersPage() {
  const { locale, timeZone, t } = useI18n();
  const confirm = useConfirm();
  const { defaultCurrency } = usePublicSettings();
  const [activeTab, setActiveTab] = useState<'orders' | 'coupons'>('orders');
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [status, setStatus] = useState<'all' | AdminOrder['status']>('all');
  const [orderQuery, setOrderQuery] = useState('');
  const [debouncedOrderQuery, flushOrderQuery, orderQueryRevision] = useDebouncedValue(orderQuery, 600);
  const trimmedQuery = debouncedOrderQuery.trim().toLowerCase();
  const filteredOrders = trimmedQuery
    ? orders.filter((order) =>
        [order.name, order.contact, order.id, order.couponCode]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(trimmedQuery)),
      )
    : orders;
  const {
    setPage: setOrderPage,
    pagedItems: pagedOrders,
    paginationProps: orderPaginationProps,
  } = useListPagination(filteredOrders, 20);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<AdminOrderDetail | null>(null);
  const [coupons, setCoupons] = useState<AdminCoupon[]>([]);
  const {
    pagedItems: pagedCoupons,
    paginationProps: couponPaginationProps,
  } = useListPagination(coupons, 20);
  const [couponCode, setCouponCode] = useState('');
  const [couponType, setCouponType] = useState<'fixed' | 'percentage'>('fixed');
  const [couponValue, setCouponValue] = useState('10');
  const [couponCurrency, setCouponCurrency] = useState(() => defaultCurrency || 'AUD');
  const couponCurrencyTouchedRef = useRef(false);
  useEffect(() => {
    if (defaultCurrency && !couponCurrencyTouchedRef.current) {
      setCouponCurrency(defaultCurrency);
    }
  }, [defaultCurrency]);
  const [couponMinimum, setCouponMinimum] = useState('');
  const [couponStartsAt, setCouponStartsAt] = useState(() => {
    const date = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000);
    return date.toISOString().slice(0, 16);
  });
  const [couponExpiresAt, setCouponExpiresAt] = useState(() => {
    const date = new Date(
      Date.now() +
        7 * 24 * 60 * 60_000 -
        new Date().getTimezoneOffset() * 60_000,
    );
    return date.toISOString().slice(0, 16);
  });
  const [error, setError] = useState<string | null>(null);
  const { pendingKey: pendingActionKey, run: runPendingAction } = usePendingKey();
  const couponIdem = usePayloadIdempotencyKey();
  const loadCoupons = () => {
    void adminApiGateway.get<AdminCoupon[]>(adminApiGateway.paths.coupons)
      .then(setCoupons)
      .catch(() => setError(t('admin.orders.couponsLoadFailed')));
  };
  const load = () => {
    setLoading(true);
    const query = status === 'all' ? '' : `?status=${status}`;
    void adminApiGateway.get<AdminOrder[]>(`${adminApiGateway.paths.orders}${query}`)
      .then((rows) => {
        setOrders(rows);
        setError(null);
      })
      .catch(() => setError(t('admin.orders.loadFailed')))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    setOrderPage(1);
  }, [status, orderQuery]);
  // 随订单状态筛选或点击搜索按钮拉取列表，避免语言切换触发重复请求
  useEffect(load, [status, orderQueryRevision]);
  // 仅首次挂载拉取优惠券列表
  useEffect(loadCoupons, []);

  async function createCoupon(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const normalizedDiscountValue =
        couponType === 'percentage'
          ? Math.round(Number(couponValue) * 100)
          : parseMajorAmount(couponValue, couponCurrency);
      const normalizedMinimum = couponMinimum.trim()
        ? parseMajorAmount(couponMinimum, couponCurrency)
        : null;
      const payload = {
        code: couponCode,
        discountType: couponType,
        discountValue: normalizedDiscountValue,
        currency: couponCurrency,
        minimumSubtotalAmount: normalizedMinimum,
        startsAt: new Date(couponStartsAt).toISOString(),
        expiresAt: new Date(couponExpiresAt).toISOString(),
      };
      await adminApiGateway.postIdempotent(
        adminApiGateway.paths.coupons,
        payload,
        couponIdem.getKey(payload),
      );
      couponIdem.reset();
      setCouponCode('');
      showToast(t('admin.orders.couponCreated'));
      loadCoupons();
    } catch (reason) {
      const msg =
        reason instanceof Error ? reason.message : t('admin.orders.couponSaveFailed');
      setError(msg);
      showToast(msg, { variant: 'error' });
    }
  }

  function setCouponActive(coupon: AdminCoupon, isActive: boolean) {
    return runPendingAction(`coupon-${coupon.id}`, async () => {
      try {
        await adminApiGateway.patch(adminApiGateway.paths.coupon(coupon.id), {
          isActive,
        });
        showToast(
          isActive
            ? t('admin.orders.couponEnabled')
            : t('admin.orders.couponDisabled'),
        );
        loadCoupons();
      } catch {
        const msg = t('admin.orders.couponUpdateFailed');
        setError(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }

  function deleteCoupon(coupon: AdminCoupon) {
    return runPendingAction(`coupon-${coupon.id}`, async () => {
      const ok = await confirm({
        description: t('admin.orders.confirmDeleteCoupon', { code: coupon.code }),
        variant: 'destructive',
      });
      if (!ok) return;
      try {
        await adminApiGateway.delete(adminApiGateway.paths.coupon(coupon.id));
        showToast(t('admin.orders.couponDeleted'));
        loadCoupons();
      } catch {
        const msg = t('admin.orders.couponDeleteFailed');
        setError(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }

  function update(
    order: AdminOrder,
    nextStatus: 'accepted' | 'cancelled',
  ) {
    return runPendingAction(`order-${order.id}`, async () => {
      if (nextStatus === 'cancelled') {
        const ok = await confirm({
          description: t('admin.orders.confirmCancel'),
          variant: 'destructive',
        });
        if (!ok) return;
      }
      try {
        await adminApiGateway.patch(adminApiGateway.paths.order(order.id), {
          status: nextStatus,
        });
        setSelected(null);
        showToast(
          nextStatus === 'accepted'
            ? t('admin.orders.orderAcceptedToast')
            : t('admin.orders.orderCancelledToast'),
        );
        load();
      } catch {
        const msg = t('admin.orders.orderUpdateFailed');
        setError(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }

  function view(order: AdminOrder) {
    return runPendingAction(`view-${order.id}`, async () => {
      try {
        setSelected(
          await adminApiGateway.get<AdminOrderDetail>(
            adminApiGateway.paths.order(order.id),
          ),
        );
      } catch {
        const msg = t('admin.orders.detailLoadFailed');
        setError(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }

  function markCashPaid(order: AdminOrder) {
    return runPendingAction(`order-${order.id}`, async () => {
      const ok = await confirm({
        description: t('admin.orders.confirmCashPaid'),
      });
      if (!ok) return;
      try {
        await adminApiGateway.post(adminApiGateway.paths.orderCashPayment(order.id));
        setSelected(null);
        showToast(t('admin.orders.cashRecordedToast'));
        load();
      } catch {
        const msg = t('admin.orders.cashRecordFailed');
        setError(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }

  function revokeCashPaid(order: AdminOrder) {
    return runPendingAction(`order-${order.id}`, async () => {
      const ok = await confirm({
        description: t('admin.orders.confirmRevokeCash'),
        variant: 'destructive',
      });
      if (!ok) return;
      try {
        await adminApiGateway.delete(adminApiGateway.paths.orderCashPayment(order.id));
        setSelected(null);
        showToast(t('admin.orders.cashRevokedToast'));
        load();
      } catch {
        const msg = t('admin.orders.cashRevokeFailed');
        setError(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }

  const majorStep = 1 / 10 ** currencyFractionDigits(couponCurrency);

  return (
    <section className="flex flex-col gap-4">
      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as typeof activeTab)}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="orders">
              {t('admin.orders.tabOrders', { count: filteredOrders.length })}
            </TabsTrigger>
            <TabsTrigger value="coupons">
              {t('admin.orders.tabCoupons', { count: coupons.length })}
            </TabsTrigger>
          </TabsList>
          {activeTab === 'orders' ? (
            <Button asChild size="sm" variant="outline">
              <a href={adminApiGateway.paths.ordersExportCsv}>
                <Download className="size-3.5" />
                {t('admin.orders.exportCsv')}
              </a>
            </Button>
          ) : null}
        </div>
        {error ? (
          <p className="mt-3 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        <TabsContent className="flex flex-col gap-2.5 sm:gap-3.5" value="orders">
          <FilterCard
            activeFilterCount={status !== 'all' ? 1 : 0}
            searchSlot={
              <SearchInput
                ariaLabel={t('admin.common.search')}
                placeholder={t('admin.orders.searchPlaceholder')}
                value={orderQuery}
                onChange={setOrderQuery}
                onSearch={flushOrderQuery}
              />
            }
          >
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('admin.orders.filterStatus')}
              <Select
                value={status}
                onChange={(event) => setStatus(event.target.value as typeof status)}
              >
                <option value="all">{t('admin.common.all')}</option>
                <option value="submitted">{t('admin.orders.status.submitted')}</option>
                <option value="accepted">{t('admin.orders.status.accepted')}</option>
                <option value="cancelled">{t('admin.orders.status.cancelled')}</option>
              </Select>
            </label>
          </FilterCard>
          {loading ? (
            <MobileInlineLoading
              label={t('admin.orders.loading')}
              variant="list"
            />
          ) : null}
          {!loading && pagedOrders.length === 0 ? (
            <MobileInlineEmpty
              title={t('admin.orders.empty')}
            />
          ) : null}
          {!loading && pagedOrders.length > 0 ? (
            <>
              <ul className="m-0 flex list-none flex-col divide-y divide-border border-y border-border bg-card p-0 sm:border">
                {pagedOrders.map((order) => (
                  <li
                    className="flex flex-col gap-1.5 p-2.5 sm:gap-2.5 sm:p-3.5"
                    key={order.id}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="m-0 text-sm font-semibold text-foreground">
                        {order.name || t('admin.orders.guestCustomer')} ·{' '}
                        {t(`admin.orders.status.${order.status}`)}
                      </h2>
                      <Badge
                        className="shrink-0 whitespace-nowrap"
                        variant={
                          order.paymentStatus === 'paid'
                            ? 'brand'
                            : order.status === 'cancelled'
                              ? 'outline'
                              : 'secondary'
                        }
                      >
                        {t(`admin.orders.payStatus.${order.paymentStatus}`)}
                        {order.paymentMethod ? ` (${order.paymentMethod})` : ''}
                      </Badge>
                    </div>
                    <p className="m-0 text-xs text-muted-foreground">{order.contact}</p>
                    <p className="m-0 text-sm font-bold text-foreground tabular-nums">
                      {formatMajorAmount(order.totalAmount, order.currency)}{' '}
                      {order.currency}
                    </p>
                    {order.discountAmount > 0 ? (
                      <p className="m-0 text-xs text-muted-foreground">
                        {t('admin.orders.couponLabel')} {order.couponCode}: −
                        {formatMajorAmount(order.discountAmount, order.currency)}{' '}
                        {order.currency} ({t('admin.orders.subtotalLabel')}{' '}
                        {formatMajorAmount(order.subtotalAmount, order.currency)})
                      </p>
                    ) : null}
                    <time className="text-[11px] text-muted-foreground tabular-nums" dateTime={order.createdAt}>
                      {formatDateTime(order.createdAt, locale, timeZone)}
                    </time>
                    <div className="flex flex-wrap gap-2 border-t border-border/60 pt-2.5">
                      <Button
                        disabled={pendingActionKey === `view-${order.id}`}
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() => void view(order)}
                      >
                        {t('admin.orders.viewItems')}
                      </Button>
                      {order.status === 'submitted' ? (
                        <>
                          <Button
                            disabled={pendingActionKey === `order-${order.id}`}
                            size="sm"
                            type="button"
                            onClick={() => void update(order, 'accepted')}
                          >
                            {t('admin.orders.accept')}
                          </Button>
                          {order.paymentStatus === 'unpaid' ||
                          order.paymentStatus === 'failed' ? (
                            <Button
                              disabled={pendingActionKey === `order-${order.id}`}
                              size="sm"
                              type="button"
                              variant="ghost"
                              onClick={() => void update(order, 'cancelled')}
                            >
                              {t('admin.orders.cancel')}
                            </Button>
                          ) : null}
                        </>
                      ) : null}
                      {order.status !== 'cancelled' &&
                      (order.paymentStatus === 'unpaid' ||
                        order.paymentStatus === 'failed') ? (
                        <Button
                          disabled={pendingActionKey === `order-${order.id}`}
                          size="sm"
                          type="button"
                          variant="secondary"
                          onClick={() => void markCashPaid(order)}
                        >
                          {t('admin.orders.registerCash')}
                        </Button>
                      ) : null}
                      {order.status !== 'cancelled' &&
                      order.paymentStatus === 'paid' &&
                      order.paymentMethod === 'cash' ? (
                        <Button
                          disabled={pendingActionKey === `order-${order.id}`}
                          size="sm"
                          type="button"
                          variant="outline"
                          onClick={() => void revokeCashPaid(order)}
                        >
                          {t('admin.orders.revokeCash')}
                        </Button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
              <PaginationBar {...orderPaginationProps} />
            </>
          ) : null}
        </TabsContent>
        <TabsContent className="@container flex flex-col gap-3.5" value="coupons">
          <Card className="flex flex-col gap-3 p-3.5">
            <div className="flex flex-col gap-1">
              <h2 className="m-0 text-sm font-semibold text-foreground">
                {t('admin.orders.coupons')}
              </h2>
              <p className="m-0 text-xs text-muted-foreground">
                {t('admin.orders.fixedPercentHint')}
              </p>
            </div>
            <form className="flex flex-col gap-3" onSubmit={createCoupon}>
              <div className="grid grid-cols-2 gap-2.5 [&>*]:min-w-0">
                <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                  {t('admin.orders.couponCode')}
                  <Input
                    maxLength={32}
                    minLength={3}
                    pattern="[-A-Za-z0-9_]{3,32}"
                    required
                    value={couponCode}
                    onChange={(event) => setCouponCode(event.currentTarget.value)}
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
                  {t('admin.orders.discountType')}
                  <Select
                    className="min-w-0"
                    value={couponType}
                    onChange={(event) =>
                      setCouponType(event.currentTarget.value as typeof couponType)
                    }
                  >
                    <option value="fixed">
                      {t('admin.orders.discountFixed')}
                    </option>
                    <option value="percentage">
                      {t('admin.orders.discountPercent')}
                    </option>
                  </Select>
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
                  {t('admin.orders.discountValue')}
                  <Input
                    min={couponType === 'percentage' ? '0.01' : majorStep}
                    max={couponType === 'percentage' ? '99.99' : undefined}
                    step={couponType === 'percentage' ? '0.01' : majorStep}
                    required
                    type="number"
                    value={couponValue}
                    onChange={(event) => setCouponValue(event.currentTarget.value)}
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
                  {t('admin.orders.currency')}
                  <CurrencySelect
                    value={couponCurrency}
                    onValueChange={(nextCurrency) => {
                      couponCurrencyTouchedRef.current = true;
                      setCouponCurrency(nextCurrency);
                    }}
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
                  {t('admin.orders.minSubtotal')}
                  <Input
                    min="0"
                    step={majorStep}
                    type="number"
                    value={couponMinimum}
                    onChange={(event) => setCouponMinimum(event.currentTarget.value)}
                  />
                </label>
                <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                  {t('admin.orders.startsAt')}
                  <Input
                    required
                    type="datetime-local"
                    value={couponStartsAt}
                    onChange={(event) => setCouponStartsAt(event.currentTarget.value)}
                  />
                </label>
                <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                  {t('admin.orders.expiresAt')}
                  <Input
                    min={couponStartsAt || undefined}
                    required
                    type="datetime-local"
                    value={couponExpiresAt}
                    onChange={(event) =>
                      setCouponExpiresAt(event.currentTarget.value)
                    }
                  />
                </label>
              </div>
              <div>
                <Button size="sm" type="submit">
                  {t('admin.orders.createCoupon')}
                </Button>
              </div>
            </form>
          </Card>
          {coupons.length === 0 ? (
            <MobileInlineEmpty
              title={t('admin.orders.noCoupons')}
            />
          ) : (
            <>
            <ul className="m-0 flex list-none flex-col divide-y divide-border border-y border-border bg-card p-0 sm:border">
              {pagedCoupons.map((coupon) => {
                const summaryText =
                  coupon.discountType === 'percentage'
                    ? t('admin.orders.percentSummary', {
                        percent: (coupon.discountValue / 100).toFixed(
                          coupon.discountValue % 100 === 0 ? 0 : 2,
                        ),
                      })
                    : t('admin.orders.fixedSummary', {
                        amount: formatMajorAmount(coupon.discountValue, coupon.currency),
                        currency: coupon.currency,
                      });
                const minText =
                  coupon.minimumSubtotalAmount && coupon.minimumSubtotalAmount > 0
                    ? ` · ${t('admin.orders.minSubtotal')} ${formatMajorAmount(coupon.minimumSubtotalAmount, coupon.currency)} ${coupon.currency}`
                    : '';
                return (
                  <li className="flex items-center justify-between gap-3 p-3.5" key={coupon.id}>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <strong className="text-sm font-semibold text-foreground">{coupon.code}</strong>
                        <Badge className="shrink-0 whitespace-nowrap" variant={coupon.isActive ? 'brand' : 'outline'}>
                          {coupon.isActive
                            ? t('admin.orders.couponActive')
                            : t('admin.orders.couponInactive')}
                        </Badge>
                      </div>
                      <p className="m-0 mt-1 text-xs text-muted-foreground tabular-nums">
                        {summaryText}
                        {minText}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        disabled={pendingActionKey === `coupon-${coupon.id}`}
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() => void setCouponActive(coupon, !coupon.isActive)}
                      >
                        {coupon.isActive
                          ? t('admin.orders.disable')
                          : t('admin.orders.enable')}
                      </Button>
                      <Button
                        disabled={pendingActionKey === `coupon-${coupon.id}`}
                        size="sm"
                        type="button"
                        variant="ghost"
                        onClick={() => void deleteCoupon(coupon)}
                      >
                        {t('admin.common.delete')}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
            <PaginationBar {...couponPaginationProps} />
            </>
          )}
        </TabsContent>
      </Tabs>
      {/* 点击“查看明细”直接弹出抽屉呈现，避免深列表页底部卡片不可见 */}
      <Drawer
        open={Boolean(selected)}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DrawerContent aria-label={t('admin.orders.detailsAria')}>
          {selected ? (
            <>
              <DrawerHeader>
                <DrawerTitle>
                  {t('admin.orders.orderTitle', { id: selected.id })}
                </DrawerTitle>
                <DrawerDescription>
                  {selected.name || selected.contact}
                  {' · '}
                  {formatMajorAmount(selected.totalAmount, selected.currency)} {selected.currency}
                </DrawerDescription>
              </DrawerHeader>
              <div className="mx-auto flex w-full max-w-lg flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
                <ul className="m-0 flex list-none flex-col divide-y divide-border border-y border-border p-0 text-xs text-foreground">
                  {selected.items.map((item) => (
                    <li className="py-2" key={item.id}>
                      {item.productName}
                      {item.variantName ? ` · ${item.variantName}` : ''}
                      {item.itemSpecification ? ` · ${item.itemSpecification}` : ''}
                      {` · ${item.quantity} × ${formatMajorAmount(selected.totalAmount ? item.unitPriceAmount : item.unitPriceAmount, item.currency)} ${item.currency}`}
                    </li>
                  ))}
                </ul>
                <div className="flex justify-end pt-1">
                  <Button size="sm" type="button" variant="outline" onClick={() => setSelected(null)}>
                    {t('admin.orders.closeDetails')}
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </DrawerContent>
      </Drawer>
    </section>
  );
}
export default AdminOrdersPage;
