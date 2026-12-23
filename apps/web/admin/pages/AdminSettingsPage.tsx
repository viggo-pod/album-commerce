import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Image as ImageIcon, Upload } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { CurrencySelect } from "@/components/currency-select.js";
import { ImageLightbox } from "@/components/ui/image-lightbox.js";
import { Input } from "@/components/ui/input.js";
import { Select } from "@/components/ui/select.js";
import { showToast } from "@/components/ui/toast.js";
import { adminApiGateway, formatByteSize } from "@/lib/admin-api-gateway.js";
import { publicApiGateway } from "@/lib/public-api-gateway.js";
import { buildTimeZoneOptions } from "@/lib/locale-format.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { SocialLinksEditor } from "@/components/social-links-editor.js";
import {
  defaultTheme,
  normalizeEditableLegalCompliance,
  resolveEffectiveLocale,
  sanitizePublicUrl,
  STORE_SETTINGS_CHANGED_EVENT,
  useFeatureFlags,
  useI18n,
  useTheme,
} from "@/design-system.js";
import { type AdminMedia, resolveAdminLogoPreviewUrl, type StoreSettings } from "./shared.js";

export function AdminSettingsPage() {
  const { t, setLocale, setTimeZone } = useI18n();
  const { setBrandStoreName, setTheme } = useTheme();
  const { setFeatureFlags } = useFeatureFlags();
  const [settings, setSettings] = useState<StoreSettings>({});
  const [message, setMessage] = useState<string | null>(null);
  const [logoLightboxOpen, setLogoLightboxOpen] = useState(false);
  const [logoPickerOpen, setLogoPickerOpen] = useState(false);
  const [logoMediaList, setLogoMediaList] = useState<AdminMedia[]>([]);
  const [logoMediaLoading, setLogoMediaLoading] = useState(false);
  const [logoUploading, setLogoUploading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [organizationRevision, setOrganizationRevision] = useState(0);
  const organizationRevisionRef = useRef(0);

  useEffect(() => {
    function refresh() {
      organizationRevisionRef.current += 1;
      setOrganizationRevision(organizationRevisionRef.current);
    }
    window.addEventListener('album-commerce:organization-changed', refresh);
    return () => {
      window.removeEventListener(
        'album-commerce:organization-changed',
        refresh,
      );
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    void adminApiGateway.getSettings<StoreSettings>({
      signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        const normalizedLocale = data.locale ?? 'en-US';
        const normalizedTimeZone = data.timeZone ?? 'UTC';
        setSettings({
          ...data,
          locale: normalizedLocale,
          timeZone: normalizedTimeZone,
          featureFlags: {
            comments: data.featureFlags?.comments ?? true,
            analytics: data.featureFlags?.analytics ?? true,
            reactions: data.featureFlags?.reactions ?? true,
            downloads: data.featureFlags?.downloads ?? true,
            stripePayment: data.featureFlags?.stripePayment === true,
            emailReceipt: data.featureFlags?.emailReceipt === true,
          },
        });
        const uiLocale =
          data.locale === 'zh-CN' || data.locale === 'en-US'
            ? data.locale
            : undefined;
        setLocale(resolveEffectiveLocale(uiLocale), { persist: false });
        setTimeZone(normalizedTimeZone);
        setTheme({
          primaryColor: defaultTheme.primaryColor,
          accentColor: defaultTheme.accentColor,
          logoUrl: sanitizePublicUrl(data.logoUrl) ?? null,
        });
        setFeatureFlags(data.featureFlags ?? {});
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return;
        }
        setLoadError(
          error instanceof Error
            ? error.message
            : t('settings.loadFailed'),
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [organizationRevision, setFeatureFlags, setLocale, setTheme, setTimeZone]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const submitRevision = organizationRevisionRef.current;
    try {
      const normalizedStoreName = settings.storeName?.trim() ?? '';
      if (!normalizedStoreName) {
        const errMsg = t('common.saveFailed');
        setMessage(errMsg);
        showToast(errMsg, { variant: 'error' });
        return;
      }
      // 仅提交当前表单实际可编辑并规范化后的站点白名单字段；分享海报与二维码模板已下沉至前端本地缓存
      const nextFlags = {
        comments: settings.featureFlags?.comments ?? true,
        analytics: settings.featureFlags?.analytics ?? true,
        reactions: settings.featureFlags?.reactions ?? true,
        downloads: settings.featureFlags?.downloads ?? true,
        stripePayment: settings.featureFlags?.stripePayment === true,
        emailReceipt: settings.featureFlags?.emailReceipt === true,
      };
      const storefrontPayload: StoreSettings = {
        storeName: normalizedStoreName,
        logoUrl: settings.logoUrl?.trim() || null,
        defaultCurrency: settings.defaultCurrency?.trim().toUpperCase() || null,
        socialLinks: settings.socialLinks ?? [],
        commentAutoPublish: settings.commentAutoPublish ?? false,
        locale: settings.locale ?? 'en-US',
        timeZone: settings.timeZone ?? 'UTC',
        featureFlags: nextFlags,
        ...normalizeEditableLegalCompliance(settings),
      };
      const saved = await adminApiGateway.saveSettings<StoreSettings>(storefrontPayload);
      if (submitRevision !== organizationRevisionRef.current) return;
      setSettings((prev) => ({
        ...prev,
        ...storefrontPayload,
        ...saved,
      }));
      setBrandStoreName(normalizedStoreName);
      publicApiGateway.invalidateCache(publicApiGateway.paths.public.settings);
      window.dispatchEvent(new Event(STORE_SETTINGS_CHANGED_EVENT));
      setTheme({
        primaryColor: defaultTheme.primaryColor,
        accentColor: defaultTheme.accentColor,
        logoUrl: sanitizePublicUrl(storefrontPayload.logoUrl) ?? null,
      });
      setFeatureFlags(nextFlags);
      if (
        storefrontPayload.locale === 'zh-CN' ||
        storefrontPayload.locale === 'en-US'
      ) {
        setLocale(storefrontPayload.locale);
      }
      if (storefrontPayload.timeZone) setTimeZone(storefrontPayload.timeZone);
      showToast(t('common.settingsSaved'));
    } catch (error) {
      if (submitRevision !== organizationRevisionRef.current) return;
      const errMsg = error instanceof Error ? error.message : t('common.saveFailed');
      setMessage(errMsg);
      showToast(errMsg, { variant: 'error' });
    }
  }

  const adminLogoPreviewUrl = resolveAdminLogoPreviewUrl(settings.logoUrl);

  async function openLogoMediaPicker() {
    setLogoPickerOpen(true);
    setLogoMediaLoading(true);
    try {
      const items = await adminApiGateway.getMediaList<AdminMedia[]>();
      setLogoMediaList(
        items.filter((item) => item.processingStatus === 'ready' && item.kind === 'image'),
      );
    } catch {
      setLogoMediaList([]);
    } finally {
      setLogoMediaLoading(false);
    }
  }

  async function handleLogoFileUpload(file: File | undefined) {
    if (!file || logoUploading) return;
    setLogoUploading(true);
    try {
      const limits = await adminApiGateway.getEffectiveUploadLimits().catch(() => null);
      if (limits && file.size > limits.maxImageBytes) {
        showToast(
          t('media.fileTooLarge', {
            name: file.name,
            limit: formatByteSize(limits.maxImageBytes),
          }),
          { variant: 'error' },
        );
        return;
      }
      const uploaded = await adminApiGateway.uploadMediaFile(file, () => undefined);
      const firstId = uploaded[0]?.id;
      if (firstId) {
        setSettings((prev) => ({
          ...prev,
          logoUrl: `/media/${firstId}/medium`,
        }));
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : t('settings.saveFailed');
      showToast(errMsg, { variant: 'error' });
    } finally {
      setLogoUploading(false);
    }
  }

  if (loading) {
    return <MobileInlineLoading label={t('common.loadingSettings')} variant="form" />;
  }
  if (loadError) {
    return (
      <section className="@container flex flex-col gap-3.5">
        <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
          {loadError}
        </p>
      </section>
    );
  }
  return (
    <section className="@container flex flex-col gap-4">
      <Card className="p-3.5">
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <div className="grid grid-cols-2 gap-3 [&>*]:min-w-0">
            <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('settings.storeName')}
              <Input
                autoComplete="organization"
                maxLength={120}
                required
                value={settings.storeName ?? ''}
                onChange={(event) =>
                  setSettings({ ...settings, storeName: event.target.value })
                }
              />
            </label>
            <div className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              <span>{t('settings.logoUrl')}</span>
              <div className="flex min-h-11 flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-input bg-card px-2.5 py-1.5">
                {adminLogoPreviewUrl ? (
                  <button
                    aria-label={t('settings.logoUrl')}
                    className="size-8 shrink-0 cursor-zoom-in overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-transparent p-0 transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    data-testid="settings-logo-preview-trigger"
                    type="button"
                    onClick={() => setLogoLightboxOpen(true)}
                  >
                    <img
                      alt={t('settings.logoUrl')}
                      className="size-full object-cover"
                      src={adminLogoPreviewUrl}
                    />
                  </button>
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-[var(--ac-panel-radius)] border border-dashed border-border bg-muted/40 text-muted-foreground">
                    <ImageIcon aria-hidden="true" className="size-4" />
                  </span>
                )}
                <Button
                  data-testid="settings-logo-media-btn"
                  disabled={logoMediaLoading}
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => void openLogoMediaPicker()}
                >
                  {t('settings.logoChooseMedia')}
                </Button>
                <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[var(--ac-btn-radius)] border border-[var(--ac-btn-border)] bg-[var(--ac-btn-surface)] px-3 text-xs font-medium text-foreground focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2">
                  <Upload aria-hidden="true" className="size-3.5" />
                  <span>{logoUploading ? t('settings.logoUploading') : t('settings.logoUploadLocal')}</span>
                  <input
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    data-testid="settings-logo-upload-input"
                    disabled={logoUploading}
                    type="file"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      void handleLogoFileUpload(file);
                    }}
                  />
                </label>
                {settings.logoUrl ? (
                  <Button
                    size="sm"
                    type="button"
                    variant="ghost"
                    onClick={() => setSettings({ ...settings, logoUrl: null })}
                  >
                    {t('settings.logoClear')}
                  </Button>
                ) : null}
              </div>
            </div>
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('settings.defaultCurrency')}
              <CurrencySelect
                allowEmpty
                emptyLabel={t('settings.selectCurrency')}
                value={settings.defaultCurrency ?? ''}
                onValueChange={(nextCurrency) =>
                  setSettings({
                    ...settings,
                    defaultCurrency: nextCurrency,
                  })
                }
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('settings.locale')}
              <Select
                className="min-w-0"
                value={settings.locale ?? 'en-US'}
                onChange={(event) =>
                  setSettings({
                    ...settings,
                    locale: event.target.value as StoreSettings['locale'],
                  })
                }
              >
                <option value="zh-CN">{t('common.localeZh')}</option>
                <option value="en-US">{t('common.localeEn')}</option>
              </Select>
            </label>
            <label className="col-span-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('settings.timeZone')}
              <Select
                value={settings.timeZone ?? 'UTC'}
                onChange={(event) =>
                  setSettings({ ...settings, timeZone: event.target.value })
                }
              >
                {buildTimeZoneOptions(settings.timeZone).map((zone) => (
                  <option key={zone} value={zone}>
                    {zone}
                  </option>
                ))}
              </Select>
            </label>
          </div>
          {/* 店铺级社媒名片渠道配置：覆盖国内与跨境社交/办公渠道 */}
          <div className="rounded-[var(--ac-panel-radius)] border border-border p-3">
            <SocialLinksEditor
              embedded
              value={settings.socialLinks ?? []}
              onChange={(socialLinks) =>
                setSettings({
                  ...settings,
                  socialLinks,
                })
              }
            />
          </div>
          <label className="flex min-h-11 items-center gap-2.5 rounded-[var(--ac-panel-radius)] border border-border bg-muted/25 px-3 py-2 text-sm text-foreground">
            <input
              checked={settings.commentAutoPublish ?? false}
              className="size-4 accent-primary"
              type="checkbox"
              onChange={(event) =>
                setSettings({
                  ...settings,
                  commentAutoPublish: event.target.checked,
                })
              }
            />
            {t('settings.autoPublishComments')}
          </label>
          <fieldset className="m-0 flex flex-col gap-2 rounded-[var(--ac-panel-radius)] border border-border p-3">
            <legend className="px-1 text-xs font-semibold text-foreground">
              {t('settings.featureFlags')}
            </legend>
            <div className="grid grid-cols-2 gap-2 [&>*]:min-w-0">
              <label className="flex min-h-10 items-center gap-2 text-xs text-foreground sm:text-sm">
                <input
                  checked={settings.featureFlags?.comments ?? true}
                  className="size-4 shrink-0 accent-primary"
                  type="checkbox"
                  onChange={(event) =>
                    setSettings({
                      ...settings,
                      featureFlags: {
                        ...settings.featureFlags,
                        comments: event.target.checked,
                      },
                    })
                  }
                />
                <span className="truncate">{t('settings.commentsEnabled')}</span>
              </label>
              <label className="flex min-h-10 items-center gap-2 text-xs text-foreground sm:text-sm">
                <input
                  checked={settings.featureFlags?.analytics ?? true}
                  className="size-4 shrink-0 accent-primary"
                  type="checkbox"
                  onChange={(event) =>
                    setSettings({
                      ...settings,
                      featureFlags: {
                        ...settings.featureFlags,
                        analytics: event.target.checked,
                      },
                    })
                  }
                />
                <span className="truncate">{t('settings.analyticsEnabled')}</span>
              </label>
              <label className="flex min-h-10 items-center gap-2 text-xs text-foreground sm:text-sm">
                <input
                  checked={settings.featureFlags?.reactions ?? true}
                  className="size-4 shrink-0 accent-primary"
                  type="checkbox"
                  onChange={(event) =>
                    setSettings({
                      ...settings,
                      featureFlags: {
                        ...settings.featureFlags,
                        reactions: event.target.checked,
                      },
                    })
                  }
                />
                <span className="truncate">{t('settings.reactionsEnabled')}</span>
              </label>
              <label className="flex min-h-10 items-center gap-2 text-xs text-foreground sm:text-sm">
                <input
                  checked={settings.featureFlags?.downloads ?? true}
                  className="size-4 shrink-0 accent-primary"
                  type="checkbox"
                  onChange={(event) =>
                    setSettings({
                      ...settings,
                      featureFlags: {
                        ...settings.featureFlags,
                        downloads: event.target.checked,
                      },
                    })
                  }
                />
                <span className="truncate">{t('settings.downloadsEnabled')}</span>
              </label>
              <label className="flex min-h-10 items-center gap-2 text-xs text-foreground sm:text-sm">
                <input
                  checked={settings.featureFlags?.stripePayment === true}
                  className="size-4 shrink-0 accent-primary"
                  data-testid="settings-stripe-payment-toggle"
                  type="checkbox"
                  onChange={(event) =>
                    setSettings({
                      ...settings,
                      featureFlags: {
                        ...settings.featureFlags,
                        stripePayment: event.target.checked,
                      },
                    })
                  }
                />
                <span className="truncate">{t('settings.stripePaymentEnabled')}</span>
              </label>
              <label className="flex min-h-10 items-center gap-2 text-xs text-foreground sm:text-sm">
                <input
                  checked={settings.featureFlags?.emailReceipt === true}
                  className="size-4 shrink-0 accent-primary"
                  data-testid="settings-email-receipt-toggle"
                  type="checkbox"
                  onChange={(event) =>
                    setSettings({
                      ...settings,
                      featureFlags: {
                        ...settings.featureFlags,
                        emailReceipt: event.target.checked,
                      },
                    })
                  }
                />
                <span className="truncate">{t('settings.emailReceiptEnabled')}</span>
              </label>
            </div>
            <p className="m-0 text-xs text-muted-foreground">
              {settings.stripeConfigured
                ? t('settings.stripeReadyHint')
                : t('settings.stripeUnconfiguredHint')}
            </p>
            <p className="m-0 text-xs text-muted-foreground">
              {settings.emailReceiptConfigured
                ? t('settings.emailReceiptReadyHint')
                : t('settings.emailReceiptUnconfiguredHint')}
            </p>
            <div
              className="mt-1 grid grid-cols-3 gap-2 rounded-[var(--ac-panel-radius)] border border-border/70 bg-muted/25 p-2.5 text-xs [&>*]:min-w-0"
              data-testid="settings-order-channels-status"
            >
              <div className="col-span-3 font-medium text-foreground">
                {t('settings.orderChannelsTitle')}
              </div>
              <div>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {t('settings.channelLocalArchive')}
                </span>
                <strong className="text-foreground">
                  {settings.orderArchiveDirConfigured
                    ? t('settings.channelConfigured')
                    : t('settings.channelUnconfigured')}
                </strong>
              </div>
              <div>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {t('settings.channelFeishuWebhook')}
                </span>
                <strong className="text-foreground">
                  {settings.feishuWebhookConfigured
                    ? t('settings.channelConfigured')
                    : t('settings.channelUnconfigured')}
                </strong>
              </div>
              <div>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {t('settings.channelGoogleDrive')}
                </span>
                <strong className="text-foreground">
                  {settings.gdriveOrderArchiveConfigured
                    ? t('settings.channelConfigured')
                    : t('settings.channelUnconfigured')}
                </strong>
              </div>
            </div>
          </fieldset>
          <fieldset className="m-0 flex flex-col gap-3 rounded-[var(--ac-panel-radius)] border border-border p-3">
            <legend className="px-1 text-xs font-semibold text-foreground">
              {t('settings.legalComplianceSection')}
            </legend>
            <p className="m-0 text-xs text-muted-foreground">
              {t('settings.legalComplianceHint')}
            </p>
            <div className="grid grid-cols-1 gap-3 @xl:grid-cols-2">
              {([
                { key: 'legalEntityName', maxLength: 160, labelKey: 'settings.legalEntityName', placeholderKey: 'settings.legalEntityNamePlaceholder' },
                { key: 'legalContactEmail', maxLength: 160, type: 'email', labelKey: 'settings.legalContactEmail', placeholderKey: 'settings.legalContactEmailPlaceholder' },
                { key: 'legalContactAddress', maxLength: 240, labelKey: 'settings.legalContactAddress', placeholderKey: 'settings.legalContactAddressPlaceholder' },
                { key: 'infraProviderName', maxLength: 160, labelKey: 'settings.infraProviderName', placeholderKey: 'settings.infraProviderNamePlaceholder' },
                { key: 'infraProviderPolicyUrl', maxLength: 2000, type: 'url', labelKey: 'settings.infraProviderPolicyUrl', placeholderKey: 'settings.infraProviderPolicyUrlPlaceholder' },
                { key: 'icpFilingNumber', maxLength: 120, labelKey: 'settings.icpFilingNumber', placeholderKey: 'settings.icpFilingNumberPlaceholder' },
                { key: 'policeFilingNumber', maxLength: 120, labelKey: 'settings.policeFilingNumber', placeholderKey: 'settings.policeFilingNumberPlaceholder' },
              ] as const).map((field) => (
                <label
                  key={field.key}
                  className="flex flex-col gap-1 text-xs font-medium text-muted-foreground"
                >
                  {t(field.labelKey)}
                  <Input
                    maxLength={field.maxLength}
                    placeholder={t(field.placeholderKey)}
                    type={'type' in field ? field.type : undefined}
                    value={settings[field.key] ?? ''}
                    onChange={(event) =>
                      setSettings({ ...settings, [field.key]: event.target.value })
                    }
                  />
                </label>
              ))}
            </div>
          </fieldset>
          {message ? (
            <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
              {message}
            </p>
          ) : null}
          <div>
            <Button type="submit">{t('common.save')}</Button>
          </div>
        </form>
      </Card>

      <Dialog open={logoPickerOpen} onOpenChange={setLogoPickerOpen}>
        <DialogContent
          className="max-h-[85vh] w-[min(92vw,26rem)] shadow-[var(--ac-shadow-md)]"
          data-testid="settings-logo-media-dialog"
        >
          <DialogHeader>
            <DialogTitle className="text-base">
              {t('settings.logoChooseMedia')}
            </DialogTitle>
          </DialogHeader>
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
            <DialogDescription className="sr-only">
              {t('settings.logoUrl')}
            </DialogDescription>
            {logoMediaLoading ? (
              <MobileInlineLoading label={t('common.loading')} />
            ) : logoMediaList.length === 0 ? (
              <p className="m-0 py-6 text-center text-xs text-muted-foreground">
                {t('settings.logoMediaEmpty')}
              </p>
            ) : (
              <div className="grid grid-cols-3 gap-2 overflow-y-auto pr-1">
                {logoMediaList.slice(0, 30).map((item) => (
                  <button
                    key={item.id}
                    aria-label={item.originalName}
                    className="aspect-square overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-muted p-0 transition-all hover:border-ring"
                    data-slot="logo-media-item"
                    type="button"
                    onClick={() => {
                      setSettings((prev) => ({
                        ...prev,
                        logoUrl: `/media/${item.id}/medium`,
                      }));
                      setLogoPickerOpen(false);
                    }}
                  >
                    <img
                      alt={item.originalName}
                      className="size-full object-cover"
                      loading="lazy"
                      src={adminApiGateway.paths.mediaPreview(item.id, 'thumbnail')}
                    />
                  </button>
                ))}
              </div>
            )}
            </div>
        </DialogContent>
      </Dialog>

      <ImageLightbox
        alt={t('settings.logoUrl')}
        open={logoLightboxOpen}
        src={adminLogoPreviewUrl}
        testId="settings-logo-lightbox"
        title={t('settings.logoUrl')}
        onOpenChange={setLogoLightboxOpen}
      />
    </section>
  );
}
export default AdminSettingsPage;
