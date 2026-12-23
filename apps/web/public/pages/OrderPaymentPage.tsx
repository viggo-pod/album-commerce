import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { ImageLightbox } from "@/components/ui/image-lightbox.js";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { appPaths } from "@album-commerce/contracts";
import { publicApiGateway } from "@/lib/public-api-gateway.js";
import { formatMoney, formatOrderDiscountFormula } from "@/lib/locale-format.js";
import { useFeatureFlags, useI18n } from "@/design-system.js";
import styles from "../features/public.module.css";
import { PublicMobileLoadingState } from "./shared.js";

interface OrderPaymentSnapshot {
  paymentStatus: string;
  status?: string;
  subtotalAmount?: number;
  discountAmount?: number;
  couponCode?: string | null;
  totalAmount?: number;
  currency?: string;
}

export function PublicOrderPaymentPage() {
  const { id = '' } = useParams();
  const [searchParams] = useSearchParams();
  const { locale, t } = useI18n();
  const { featureFlags } = useFeatureFlags();
  const stripePaymentEnabled = featureFlags.stripePayment === true;
  const paymentCancelled = searchParams.get('cancelled') === '1';
  const [snapshot, setSnapshot] = useState<OrderPaymentSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [checkoutQr, setCheckoutQr] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [qrLightboxOpen, setQrLightboxOpen] = useState(false);

  const paymentStatus = snapshot?.paymentStatus ?? null;
  const orderStatus = snapshot?.status;
  const canPayOnline =
    stripePaymentEnabled &&
    (paymentStatus === 'unpaid' || paymentStatus === 'failed') &&
    orderStatus !== 'cancelled';

  const paymentStatusLabel =
    paymentStatus === 'paid'
      ? t('order.payStatus.paid')
      : paymentStatus === 'pending'
        ? t('order.payStatus.pending')
        : paymentStatus === 'failed'
          ? t('order.payStatus.failed')
          : paymentStatus === 'unpaid'
            ? t('order.payStatus.unpaid')
            : paymentStatus;

  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    const loadStatus = () => {
      publicApiGateway
        .get<OrderPaymentSnapshot>(
          publicApiGateway.paths.public.orderPaymentStatus(id),
        )
        .then((result) => {
          if (!current) return;
          setSnapshot(result);
          if (result.paymentStatus === 'pending') {
            timer = window.setTimeout(loadStatus, 2_000);
          }
        })
        .catch(() => {
          if (current) setError(t('order.paymentLoadFailed'));
        });
    };
    loadStatus();
    return () => {
      current = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [id, t]);

  // 待付款或失败订单允许直接在订单状态页重新拉起 Stripe 支付链接与二维码
  async function startCheckout() {
    if (!id || checkoutLoading) return;
    setCheckoutError(null);
    setCheckoutLoading(true);
    try {
      const session = await publicApiGateway.post<{
        url: string;
        expiresAt: string;
      }>(publicApiGateway.paths.public.orderCheckout(id));
      setCheckoutUrl(session.url);
      setCheckoutQr(await QRCode.toDataURL(session.url, { margin: 1 }));
    } catch {
      setCheckoutError(t('order.onlineUnavailable'));
    } finally {
      setCheckoutLoading(false);
    }
  }

  return (
    <main className={`${styles.page} @container`}>
      <Card className="flex flex-col gap-3 p-5">
        <div className="flex items-start justify-between gap-2">
          {id ? (
            <p className="m-0 min-w-0 flex-1 break-all font-mono text-xs text-muted-foreground">
              {t('order.reference')}: {id}
            </p>
          ) : (
            <span />
          )}
          {paymentStatusLabel ? (
            <Badge
              className="shrink-0 whitespace-nowrap"
              variant={paymentStatus === 'paid' ? 'brand' : 'secondary'}
            >
              {paymentStatusLabel}
            </Badge>
          ) : null}
        </div>
        {error ? (
          <p className="m-0 border-l-2 border-destructive bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        {paymentStatusLabel ? (
          <div className="flex flex-col gap-2 border-y border-border bg-muted/25 px-3.5 py-2.5" role="status">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t('order.paymentStatusLabel')}
              </span>
              <strong className="text-xs font-semibold text-foreground">
                {paymentStatusLabel}
              </strong>
            </div>
            {typeof snapshot?.subtotalAmount === 'number' &&
            typeof snapshot?.discountAmount === 'number' &&
            snapshot.discountAmount > 0 &&
            typeof snapshot?.totalAmount === 'number' &&
            snapshot?.currency ? (
              <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t('order.couponBreakdown')}
                  </span>
                  {snapshot.couponCode ? (
                    <Badge className="shrink-0 font-mono text-[11px]" variant="secondary">
                      {snapshot.couponCode}
                    </Badge>
                  ) : null}
                </div>
                <p
                  className="m-0 text-right text-xs font-medium text-foreground tabular-nums"
                  data-testid="order-discount-formula"
                >
                  {formatOrderDiscountFormula(
                    snapshot.subtotalAmount,
                    snapshot.discountAmount,
                    snapshot.totalAmount,
                    snapshot.currency,
                    locale,
                  )}
                </p>
              </div>
            ) : null}
            {typeof snapshot?.totalAmount === 'number' && snapshot?.currency ? (
              <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {t('order.total')}
                </span>
                <strong className="text-sm font-bold text-foreground tabular-nums">
                  {formatMoney(snapshot.totalAmount, snapshot.currency, locale)}
                </strong>
              </div>
            ) : null}
          </div>
        ) : error ? null : (
          <PublicMobileLoadingState label={t('common.loading')} variant="order" />
        )}
        {orderStatus === 'cancelled' ? (
          <p className="m-0 border-l-2 border-destructive bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="status">
            {t('order.orderCancelledNotice')}
          </p>
        ) : null}
        {paymentStatus === 'pending' ? (
          <p className="m-0 text-xs text-muted-foreground">{t('order.paymentPending')}</p>
        ) : null}
        {stripePaymentEnabled && paymentCancelled && paymentStatus !== 'paid' ? (
          <p className="m-0 border-l-2 border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground" role="status">
            {t('order.paymentCancelled')}
          </p>
        ) : null}
        {stripePaymentEnabled && checkoutUrl && checkoutQr ? (
          <div className="flex flex-col items-center gap-2 rounded-[var(--ac-panel-radius)] border border-border bg-card p-3">
            <Button asChild size="sm">
              <a
                href={checkoutUrl}
                rel="noreferrer"
                target="_blank"
              >
                {t('order.continuePayment')}
              </a>
            </Button>
            <button
              aria-label={t('order.scanToPay')}
              className="cursor-zoom-in rounded-[var(--ac-panel-radius)] border border-border bg-[var(--ac-qr-surface)] p-1.5"
              data-slot="qr-zoom-trigger"
              type="button"
              onClick={() => setQrLightboxOpen(true)}
            >
              <img
                alt={t('order.scanToPay')}
                className="aspect-square size-40 max-h-40 max-w-full object-contain"
                src={checkoutQr}
              />
            </button>
          </div>
        ) : null}
        {stripePaymentEnabled ? (
          <>
            <ImageLightbox
              alt={t('order.scanToPay')}
              closeLabel={t('common.close')}
              open={qrLightboxOpen}
              src={checkoutQr}
              testId="order-payment-qr-lightbox"
              title={t('order.scanToPay')}
              onOpenChange={setQrLightboxOpen}
            />
            {checkoutError ? (
              <p className="m-0 text-xs font-medium text-destructive" role="alert">
                {checkoutError}
              </p>
            ) : null}
          </>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {canPayOnline ? (
            <Button
              disabled={checkoutLoading}
              size="sm"
              type="button"
              onClick={() => void startCheckout()}
            >
              {checkoutLoading ? t('common.loading') : t('order.payOnline')}
            </Button>
          ) : null}
          <Button asChild size="sm" variant="outline">
            <Link to={appPaths.catalog()}>
              {t('order.continueBrowsing')}
            </Link>
          </Button>
        </div>
      </Card>
    </main>
  );
}
export default PublicOrderPaymentPage;
