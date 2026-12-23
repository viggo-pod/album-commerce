import { useEffect, useRef, useState } from 'react';
import { Copy, Download, FileText, Grid3x3, Share2 } from 'lucide-react';
import {
  appPaths,
  resolveLocalizedText,
  resolveSharePosterTemplateId,
  resolveStoreQrTemplateId,
  type LocalizedTextValue,
} from '@album-commerce/contracts';

import { Button } from '@/components/ui/button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.js';
import { ImageLightbox } from '@/components/ui/image-lightbox.js';
import { showToast } from '@/components/ui/toast.js';
import {
  useI18n,
  usePublicSettings,
  useTheme,
} from '@/design-system.js';
import { adminApiGateway } from '@/lib/admin-api-gateway.js';
import { copyShareText, shareOrDownloadFiles } from '@/lib/file-sharing.js';
import { publicApiGateway } from '@/lib/public-api-gateway.js';
import { createPublicShortLink } from '@/lib/short-links.js';
import {
  buildPosterTemplateLabels,
  buildPrivateShareCopyTemplate,
  renderNineGridTiles,
  renderSharePosterToCanvas,
} from '@/lib/styled-poster.js';
import { resolvePreviewQrOrigin } from '@/lib/styled-qr.js';

export interface SharePosterTarget {
  title: string;
  targetType: 'album' | 'product' | 'share';
  targetKey: string;
  shortCode?: string | null;
  fallbackPath?: string;
  coverUrl?: string | null;
}

interface ShareSettingSnapshot {
  storeName?: string;
  logoUrl?: string | null;
  sharePosterSubtitle?: LocalizedTextValue | null;
  sharePosterFooterText?: LocalizedTextValue | null;
}

/** 从实时设置（或降级缓存）解析海报文案；实时接口成功返回但省略某键表示库内已清空，应回退默认文案而非旧缓存。 */
function resolveEffectivePosterCopy(
  liveValue: LocalizedTextValue | null | undefined,
  liveLoaded: boolean,
  cachedValue: LocalizedTextValue | null,
  locale: string,
  fallbackDefault: string,
): string {
  const effective = liveLoaded ? (liveValue ?? null) : cachedValue;
  return resolveLocalizedText(effective, locale, fallbackDefault);
}

export interface SharePosterDialogProps {
  target: SharePosterTarget | null;
  mode?: 'public' | 'admin';
  onClose: () => void;
}

/** 分享海报与短链复制弹窗：每次打开实时拉取最新店铺品牌信息与海报文案，模板样式读取本地缓存。 */
export function SharePosterDialog({
  target,
  mode = 'public',
  onClose,
}: SharePosterDialogProps) {
  const { locale, t } = useI18n();
  const {
    storeName,
    storeLogoUrl,
    sharePosterSubtitle: storePosterSubtitle,
    sharePosterFooterText: storePosterFooterText,
  } = usePublicSettings();
  const { shareTemplatePrefs } = useTheme();
  const [liveSettings, setLiveSettings] = useState<ShareSettingSnapshot>({});
  const [liveSettingsLoaded, setLiveSettingsLoaded] = useState(false);
  const [settingsReady, setSettingsReady] = useState(false);
  const [shortPath, setShortPath] = useState('');
  const [shortUrl, setShortUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [posterDataUrl, setPosterDataUrl] = useState('');
  const [generatingGrid, setGeneratingGrid] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // 每次打开分享弹窗时实时获取最新店铺品牌信息（店名与 Logo）；海报与二维码模板读取当前角色本地缓存
  useEffect(() => {
    if (!target) {
      setLiveSettings({});
      setLiveSettingsLoaded(false);
      setSettingsReady(false);
      setLightboxOpen(false);
      return;
    }
    let active = true;
    setLiveSettingsLoaded(false);
    setSettingsReady(false);
    const loadLatest = async (): Promise<{
      ok: boolean;
      data: ShareSettingSnapshot;
    }> => {
      try {
        if (mode === 'admin') {
          adminApiGateway.invalidateCache(adminApiGateway.paths.settings);
          return {
            ok: true,
            data: (await adminApiGateway.getSettings<ShareSettingSnapshot>()) ?? {},
          };
        }
        publicApiGateway.invalidateCache(publicApiGateway.paths.public.settings);
        return {
          ok: true,
          data: (await publicApiGateway.getSettings<ShareSettingSnapshot>()) ?? {},
        };
      } catch {
        return { ok: false, data: {} };
      }
    };
    void loadLatest().then((result) => {
      if (!active) return;
      setLiveSettings(result.data);
      setLiveSettingsLoaded(result.ok);
      setSettingsReady(true);
    });
    return () => {
      active = false;
    };
  }, [mode, target]);

  // 解析或生成 6 位 base62 短链
  useEffect(() => {
    if (!target) {
      setShortPath('');
      setShortUrl('');
      setPosterDataUrl('');
      return;
    }
    const origin =
      typeof window !== 'undefined' ? window.location.origin : '';
    if (target.shortCode) {
      const resolvedPath = appPaths.shortLink(target.shortCode);
      setShortPath(resolvedPath);
      setShortUrl(`${origin}${resolvedPath}`);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    if (mode === 'admin') {
      void adminApiGateway
        .createShortLink({
          targetType: target.targetType === 'share' ? 'share' : 'album',
          targetKey: target.targetKey,
        })
        .then((res) => {
          if (!active) return;
          const resolvedPath = appPaths.shortLink(res.code);
          setShortPath(resolvedPath);
          setShortUrl(`${origin}${resolvedPath}`);
        })
        .catch(() => {
          if (!active) return;
          showToast(t('admin.shareDialog.shortLinkFailed'), { variant: 'error' });
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    } else {
      const fallbackPath =
        target.fallbackPath ??
        (target.targetType === 'product'
          ? appPaths.product(target.targetKey)
          : appPaths.album(target.targetKey));
      void createPublicShortLink(target.targetType, target.targetKey, fallbackPath)
        .then((res) => {
          if (!active) return;
          setShortPath(res.path);
          setShortUrl(res.url);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }
    return () => {
      active = false;
    };
  }, [mode, target, t]);

  const effectiveStoreName =
    liveSettings.storeName?.trim() || storeName.trim() || t('store.title');
  const effectiveLogoUrl =
    liveSettings.logoUrl !== undefined ? liveSettings.logoUrl : storeLogoUrl;
  const effectiveTemplateId = resolveSharePosterTemplateId(
    shareTemplatePrefs.sharePosterTemplate,
  );
  const effectiveQrTemplateId = resolveStoreQrTemplateId(
    shareTemplatePrefs.storeQrTemplate,
  );
  const effectiveSubtitle = resolveEffectivePosterCopy(
    liveSettings.sharePosterSubtitle,
    liveSettingsLoaded,
    storePosterSubtitle,
    locale,
    t('settings.sharePosterSubtitleDefault'),
  );
  const effectiveFooterText = resolveEffectivePosterCopy(
    liveSettings.sharePosterFooterText,
    liveSettingsLoaded,
    storePosterFooterText,
    locale,
    t('settings.sharePosterFooterDefault'),
  );

  useEffect(() => {
    if (!target || !settingsReady) return;
    const storeOrigin = resolvePreviewQrOrigin();
    const resolvedFallbackPath =
      target.fallbackPath ??
      (target.targetType === 'product'
        ? appPaths.product(target.targetKey)
        : appPaths.album(target.targetKey));
    const effectiveQrUrl =
      shortUrl || (storeOrigin ? `${storeOrigin}${resolvedFallbackPath}` : '');
    if (!effectiveQrUrl) return;
    let active = true;
    const canvas = canvasRef.current ?? document.createElement('canvas');
    canvasRef.current = canvas;

    void renderSharePosterToCanvas(canvas, {
      templateId: effectiveTemplateId,
      qrTemplateId: effectiveQrTemplateId,
      storeName: effectiveStoreName,
      subtitle: effectiveSubtitle,
      footerText: effectiveFooterText,
      albumTitle: target.title,
      coverUrl: target.coverUrl,
      logoUrl: effectiveLogoUrl,
      qrUrl: effectiveQrUrl,
      labels: buildPosterTemplateLabels(t),
    }).then((dataUrl) => {
      if (active && dataUrl) {
        setPosterDataUrl(dataUrl);
      }
    });

    return () => {
      active = false;
    };
  }, [
    effectiveFooterText,
    effectiveLogoUrl,
    effectiveQrTemplateId,
    effectiveStoreName,
    effectiveSubtitle,
    effectiveTemplateId,
    settingsReady,
    shortUrl,
    t,
    target,
  ]);

  if (!target) return null;

  async function handleCopyLink() {
    if (!shortUrl) return;
    const ok = await copyShareText(shortUrl);
    if (ok) {
      showToast(
        shortPath
          ? t('store.copiedShortLink', { path: shortPath })
          : t('admin.shareDialog.linkCopied'),
      );
    } else {
      showToast(t('admin.shareDialog.linkCopyFailed'), { variant: 'error' });
    }
  }

  /** 直接导出并保存生成的分享海报图片，避免浏览器剪贴板写入图片不兼容导致的失败。 */
  function handleSaveImage() {
    const exportUrl =
      posterDataUrl || canvasRef.current?.toDataURL('image/png') || null;
    if (!exportUrl) return;
    const link = document.createElement('a');
    link.href = exportUrl;
    link.download = `${target?.targetKey ?? 'share'}-poster.png`;
    link.click();
    showToast(t('admin.shareDialog.posterSaved'));
  }

  /** 调用系统原生分享面板（仅分享链接与标题，用户取消不提示错误）。 */
  async function handleNativeShare() {
    if (!shortUrl || typeof navigator.share !== 'function') return;
    try {
      await navigator.share({ title: target?.title, url: shortUrl });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      showToast(t('admin.shareDialog.linkCopyFailed'), { variant: 'error' });
    }
  }

  /** 复制微信/私域配图文案模板。 */
  async function handleCopyCaption() {
    if (!target || !shortUrl) return;
    const caption = buildPrivateShareCopyTemplate({
      storeName: effectiveStoreName,
      title: target.title,
      shortUrl,
      locale,
    });
    const ok = await copyShareText(caption);
    showToast(
      ok ? t('admin.shareDialog.captionCopied') : t('admin.shareDialog.linkCopyFailed'),
      ok ? undefined : { variant: 'error' },
    );
  }

  /** 生成 3x3 九宫格切图并触发系统文件分享或批量下载。 */
  async function handleNineGridShare() {
    if (!target || generatingGrid) return;
    const primaryUrl = target.coverUrl || posterDataUrl;
    if (!primaryUrl) return;
    setGeneratingGrid(true);
    try {
      let tiles = await renderNineGridTiles(primaryUrl, target.targetKey);
      if (tiles.length === 0 && posterDataUrl && primaryUrl !== posterDataUrl) {
        tiles = await renderNineGridTiles(posterDataUrl, target.targetKey);
      }
      if (tiles.length === 0) {
        showToast(t('admin.shareDialog.nineGridFailed'), { variant: 'error' });
        return;
      }
      const caption = buildPrivateShareCopyTemplate({
        storeName: effectiveStoreName,
        title: target.title,
        shortUrl: shortUrl || target.title,
        locale,
      });
      await shareOrDownloadFiles(tiles, target.title, caption);
      showToast(t('admin.shareDialog.nineGridReady'));
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      showToast(t('admin.shareDialog.nineGridFailed'), { variant: 'error' });
    } finally {
      setGeneratingGrid(false);
    }
  }

  const canNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const intentText = encodeURIComponent(
    shortUrl ? `${target.title} ${shortUrl}` : target.title,
  );
  const privateIntents = shortUrl
    ? [
        {
          key: 'whatsapp',
          label: t('admin.shareDialog.shareWhatsApp'),
          href: `https://wa.me/?text=${intentText}`,
        },
        {
          key: 'line',
          label: t('admin.shareDialog.shareLine'),
          href: `https://line.me/R/msg/text/?${intentText}`,
        },
      ]
    : [];

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !lightboxOpen) onClose();
        }}
      >
        <DialogContent
          className="w-[min(calc(100vw-2rem),28rem)] shadow-[var(--ac-shadow-md)]"
          data-testid="share-poster-dialog"
          onEscapeKeyDown={(event) => {
            if (lightboxOpen) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (lightboxOpen) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (lightboxOpen) event.preventDefault();
          }}
        >
          <DialogHeader
            className="px-5 py-3.5"
            closeLabel={t('admin.shareDialog.closeAria')}
          >
            <DialogTitle className="truncate text-base">
              {t('admin.shareDialog.title', { title: target.title })}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {t('admin.shareDialog.title', { title: target.title })}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5">

        <div className="flex flex-col items-center gap-3">
          {posterDataUrl ? (
            <button
              aria-label={t('admin.shareDialog.title', { title: target.title })}
              className="group cursor-zoom-in overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-transparent p-0 shadow-[var(--ac-shadow-xs)] transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="share-poster-zoom-trigger"
              type="button"
              onClick={() => setLightboxOpen(true)}
            >
              <img
                alt={target.title}
                className="block max-h-[380px] w-auto object-contain"
                data-poster-template={effectiveTemplateId}
                data-qr-template={effectiveQrTemplateId}
                data-testid="share-poster-preview"
                src={posterDataUrl}
              />
            </button>
          ) : (
            <div className="flex h-[280px] w-full items-center justify-center rounded-[var(--ac-panel-radius)] border border-dashed border-border text-xs text-muted-foreground">
              {t('admin.shareDialog.generatingPoster')}
            </div>
          )}
          {shortUrl ? (
            <code className="w-full break-all rounded-[var(--ac-btn-radius)] border border-border bg-muted/50 px-3 py-1.5 text-center font-mono text-xs text-foreground">
              {shortUrl}
            </code>
          ) : (
            <span className="text-xs text-muted-foreground">
              {loading ? t('admin.shareDialog.generatingLink') : ''}
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <Button
            data-testid="share-poster-copy-link"
            disabled={!shortUrl}
            type="button"
            variant="outline"
            onClick={() => void handleCopyLink()}
          >
            <Copy className="size-4" />
            {t('admin.shareDialog.copyLink')}
          </Button>
          <Button
            data-testid="share-poster-save-image"
            disabled={!posterDataUrl}
            type="button"
            variant="outline"
            onClick={handleSaveImage}
          >
            <Download className="size-4" />
            {t('admin.shareDialog.saveImage')}
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-2.5" data-testid="share-private-kit">
          <Button
            data-testid="share-copy-caption"
            disabled={!shortUrl}
            size="sm"
            type="button"
            variant="outline"
            onClick={() => void handleCopyCaption()}
          >
            <FileText className="size-4" />
            {t('admin.shareDialog.copyCaption')}
          </Button>
          <Button
            data-testid="share-nine-grid-btn"
            disabled={generatingGrid || (!target.coverUrl && !posterDataUrl)}
            size="sm"
            type="button"
            variant="outline"
            onClick={() => void handleNineGridShare()}
          >
            <Grid3x3 className="size-4" />
            {t('admin.shareDialog.nineGridBtn')}
          </Button>
        </div>
        {canNativeShare ? (
          <Button
            data-testid="share-poster-native-share"
            disabled={!shortUrl}
            type="button"
            onClick={() => void handleNativeShare()}
          >
            <Share2 className="size-4" />
            {t('admin.shareDialog.nativeShare')}
          </Button>
        ) : null}
        {privateIntents.length > 0 ? (
          <div className="grid grid-cols-2 gap-2" data-testid="share-poster-intents">
            {privateIntents.map((intent) => (
              <Button asChild key={intent.key} size="sm" variant="outline">
                <a href={intent.href} rel="noopener noreferrer" target="_blank">
                  {intent.label}
                </a>
              </Button>
            ))}
          </div>
        ) : null}
          </div>
        </DialogContent>
      </Dialog>

      <ImageLightbox
        alt={target.title}
        closeLabel={t('admin.shareDialog.closeAria')}
        imageClassName="aspect-[750/1220] h-auto w-auto max-h-[calc(100dvh-1.5rem)] max-w-[calc(100vw-1.5rem)] select-none object-contain"
        open={lightboxOpen}
        src={posterDataUrl}
        testId="share-poster-lightbox"
        title={t('admin.shareDialog.title', { title: target.title })}
        onOpenChange={setLightboxOpen}
      />
    </>
  );
}
