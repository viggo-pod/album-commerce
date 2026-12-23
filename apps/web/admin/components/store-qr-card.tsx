import { useEffect, useState } from 'react';
import { resolveStoreQrTemplateId } from '@album-commerce/contracts';
import { Button } from '@/components/ui/button.js';
import { ImageLightbox } from '@/components/ui/image-lightbox.js';
import { showToast } from '@/components/ui/toast.js';
import { copyShareText } from '@/lib/file-sharing.js';
import {
  renderLiquidStoreQrDataUrl,
  resolveQrTemplateMeta,
} from '@/lib/styled-qr.js';
import { useI18n, usePublicSettings, useTheme } from '@/design-system.js';
import { resolveAdminLogoPreviewUrl } from '../pages/shared.js';

/** 商家端「我的」页独立店铺二维码卡片：随本地缓存二维码模板与公开品牌设置实时更新。 */
export function StoreQrCard() {
  const { t } = useI18n();
  const { shareTemplatePrefs } = useTheme();
  const { storeName, storeLogoUrl, ensurePublicSettings } = usePublicSettings();
  const [storeQrUrl, setStoreQrUrl] = useState<string | null>(null);
  const [qrCopied, setQrCopied] = useState(false);
  const [qrLightboxOpen, setQrLightboxOpen] = useState(false);

  useEffect(() => {
    ensurePublicSettings();
  }, [ensurePublicSettings]);

  const activeQrTemplateId = resolveStoreQrTemplateId(
    shareTemplatePrefs.storeQrTemplate,
  );
  const activeQrMeta = resolveQrTemplateMeta(activeQrTemplateId);
  const resolvedLogoUrl = resolveAdminLogoPreviewUrl(storeLogoUrl);

  useEffect(() => {
    let active = true;
    void renderLiquidStoreQrDataUrl({
      templateId: activeQrTemplateId,
      url: window.location.origin,
      storeName: storeName.trim(),
      fallbackStoreName: t('store.title'),
      subtitle: t(activeQrMeta.tagKey),
      logoUrl: resolvedLogoUrl,
    })
      .then((dataUrl) => {
        if (active) setStoreQrUrl(dataUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [
    activeQrMeta.tagKey,
    activeQrTemplateId,
    resolvedLogoUrl,
    storeName,
    t,
  ]);

  return (
    <section
      aria-label={t('settings.storeQrTitle')}
      className="flex flex-col items-start gap-3 border-y border-border bg-card p-4 sm:border"
      data-testid="admin-store-qr-card"
    >
      <h2 className="m-0 text-sm font-semibold text-foreground">
        {t('settings.storeQrTitle')}
      </h2>
      {storeQrUrl ? (
        <button
          aria-label={t('settings.storeQrAlt')}
          className="group cursor-zoom-in overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-[var(--ac-qr-surface)] p-0 transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="store-qr-preview-trigger"
          type="button"
          onClick={() => setQrLightboxOpen(true)}
        >
          <img
            alt={t('settings.storeQrAlt')}
            className="aspect-[600/650] w-40 max-w-full object-contain transition-transform duration-150 group-hover:scale-[1.02]"
            src={storeQrUrl}
          />
        </button>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          type="button"
          variant="outline"
          onClick={() => {
            void copyShareText(window.location.origin).then((ok) => {
              setQrCopied(ok);
              if (ok) {
                showToast(t('settings.storeLinkCopied'));
              }
            });
          }}
        >
          {qrCopied
            ? t('settings.storeLinkCopied')
            : t('settings.copyStoreLink')}
        </Button>
        {storeQrUrl ? (
          <Button asChild size="sm" variant="outline">
            <a download="store-qr.png" href={storeQrUrl}>
              {t('settings.downloadQrPng')}
            </a>
          </Button>
        ) : null}
      </div>

      <ImageLightbox
        alt={t('settings.storeQrAlt')}
        imageClassName="aspect-[600/650] h-auto w-auto max-h-[calc(100dvh-1.5rem)] max-w-[calc(100vw-1.5rem)] select-none object-contain"
        open={qrLightboxOpen}
        src={storeQrUrl}
        testId="store-qr-lightbox"
        title={t('settings.storeQrTitle')}
        onOpenChange={setQrLightboxOpen}
      />
    </section>
  );
}
