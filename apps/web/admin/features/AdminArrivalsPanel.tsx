import { useCallback, useEffect, useRef, useState } from "react";
import { BellRing, Send, X } from "lucide-react";
import {
  NEW_ARRIVAL_DAILY_CAP_DEFAULT,
  NEW_ARRIVAL_WINDOW_DEFAULT_SECONDS,
  NEW_ARRIVAL_WINDOW_MAX_SECONDS,
  NEW_ARRIVAL_WINDOW_MIN_SECONDS,
  normalizeLocalizedTextMap,
  resolveLocalizedText,
  type LocalizedTextLocale,
  type LocalizedTextValue,
  type NewArrivalCampaignStatus,
  type NewArrivalConfig,
} from "@album-commerce/contracts";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { Input } from "@/components/ui/input.js";
import { Switch } from "@/components/ui/switch.js";
import { showToast } from "@/components/ui/toast.js";
import { MobileInlineEmpty } from "@/components/mobile-inline-empty.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { useI18n } from "@/design-system.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { formatDateTime } from "@/lib/locale-format.js";
import { publicApiGateway } from "@/lib/public-api-gateway.js";
import {
  ensureBrowserPushSubscription,
  isBrowserPushSupported,
} from "@/lib/web-push-client.js";

interface ArrivalCampaignPreviewItem {
  id: string;
  name: string;
  slug: string;
  coverMediaId: string | null;
}

interface ArrivalCampaignSummary {
  id: string;
  status: NewArrivalCampaignStatus;
  triggerSource: string;
  customTitle: LocalizedTextValue | null;
  customBody: LocalizedTextValue | null;
  windowEndsAt: string;
  sentAt: string | null;
  targetAudienceCount: number;
  sentCount: number;
  failedCount: number;
  skippedCapCount: number;
  clickCount: number;
  itemCount: number;
  previewItems: ArrivalCampaignPreviewItem[];
  createdAt: string;
  updatedAt: string;
}

interface ArrivalSummaryResponse {
  config: NewArrivalConfig;
  pushConfigured: boolean;
  storeName: string;
  subscriberStats: {
    optedInVisitors: number;
    activeDevices: number;
  };
  campaigns: ArrivalCampaignSummary[];
}

/** 商家端上新推送中心：聚合窗口倒计时控制、文案预览改写、防轰炸配置与漏斗战报。 */
export function AdminArrivalsPanel() {
  const { locale, timeZone, t } = useI18n();
  const mountedRef = useRef(true);
  const [summary, setSummary] = useState<ArrivalSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [enabled, setEnabled] = useState(true);
  const [windowSeconds, setWindowSeconds] = useState(
    String(NEW_ARRIVAL_WINDOW_DEFAULT_SECONDS),
  );
  const [dailyCap, setDailyCap] = useState(String(NEW_ARRIVAL_DAILY_CAP_DEFAULT));
  const [savingConfig, setSavingConfig] = useState(false);
  const [testingPush, setTestingPush] = useState(false);

  const [draftCopies, setDraftCopies] = useState<
    Record<string, { title: string; body: string }>
  >({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSummary = useCallback(async (signal?: AbortSignal) => {
    if (!mountedRef.current || signal?.aborted) return;
    setLoading(true);
    try {
      const data = await adminApiGateway.get<ArrivalSummaryResponse>(
        adminApiGateway.paths.newArrivalsSummary,
        { signal },
      );
      if (!mountedRef.current || signal?.aborted) return;
      setSummary(data);
      setEnabled(data.config.enabled);
      setWindowSeconds(String(data.config.windowSeconds));
      setDailyCap(String(data.config.dailyCapPerVisitor));
      setDraftCopies((prev) => {
        const next: Record<string, { title: string; body: string }> = { ...prev };
        for (const campaign of data.campaigns) {
          if (!next[campaign.id]) {
            next[campaign.id] = {
              title: resolveLocalizedText(campaign.customTitle, locale, ""),
              body: resolveLocalizedText(campaign.customBody, locale, ""),
            };
          }
        }
        return next;
      });
      setError(null);
    } catch (reason: unknown) {
      if (
        !mountedRef.current ||
        signal?.aborted ||
        (reason instanceof DOMException && reason.name === "AbortError")
      ) {
        return;
      }
      const message = t("admin.feed.loadFailed");
      setError(message);
      showToast(message, { variant: "error" });
    } finally {
      if (mountedRef.current && !signal?.aborted) setLoading(false);
    }
  }, [locale, t]);

  useEffect(() => {
    const controller = new AbortController();
    void loadSummary(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadSummary]);

  async function saveConfig() {
    const parsedWindow = Number(windowSeconds);
    const parsedCap = Number(dailyCap);
    if (
      !Number.isInteger(parsedWindow) ||
      parsedWindow < NEW_ARRIVAL_WINDOW_MIN_SECONDS ||
      parsedWindow > NEW_ARRIVAL_WINDOW_MAX_SECONDS ||
      !Number.isInteger(parsedCap) ||
      parsedCap < 1 ||
      parsedCap > 20
    ) {
      showToast(t("admin.arrivals.configInvalid"), { variant: "error" });
      return;
    }
    setSavingConfig(true);
    try {
      await adminApiGateway.put(adminApiGateway.paths.settings, {
        newArrivalConfig: {
          enabled,
          windowSeconds: parsedWindow,
          dailyCapPerVisitor: parsedCap,
        },
      });
      if (!mountedRef.current) return;
      showToast(t("admin.arrivals.configSaved"));
      await loadSummary();
    } catch {
      if (mountedRef.current) {
        showToast(t("admin.arrivals.configSaveFailed"), { variant: "error" });
      }
    } finally {
      if (mountedRef.current) setSavingConfig(false);
    }
  }

  async function sendTestNotification() {
    setTestingPush(true);
    try {
      if (!isBrowserPushSupported()) {
        showToast(t("admin.arrivals.testPushFailed"), { variant: "error" });
        return;
      }
      const publicPush = await publicApiGateway.getPushSubscription();
      const publicKey = publicPush.publicKey;
      if (!publicPush.available || !publicKey) {
        showToast(t("admin.arrivals.testPushFailed"), { variant: "error" });
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        showToast(t("admin.arrivals.testPushFailed"), { variant: "error" });
        return;
      }
      const normalizedSubscription = await ensureBrowserPushSubscription(publicKey);
      if (
        !normalizedSubscription?.endpoint ||
        !normalizedSubscription.keys?.auth ||
        !normalizedSubscription.keys?.p256dh
      ) {
        showToast(t("admin.arrivals.testPushFailed"), { variant: "error" });
        return;
      }
      await adminApiGateway.post(adminApiGateway.paths.newArrivalTest, {
        locale,
        subscription: {
          endpoint: normalizedSubscription.endpoint,
          keys: {
            auth: normalizedSubscription.keys.auth,
            p256dh: normalizedSubscription.keys.p256dh,
          },
        },
      });
      if (mountedRef.current) {
        showToast(t("admin.arrivals.testPushSent"));
      }
    } catch {
      if (mountedRef.current) {
        showToast(t("admin.arrivals.testPushFailed"), { variant: "error" });
      }
    } finally {
      if (mountedRef.current) setTestingPush(false);
    }
  }

  async function saveCampaignCopy(id: string) {
    const draft = draftCopies[id] ?? { title: "", body: "" };
    const existing = summary?.campaigns.find((item) => item.id === id);
    const editLoc: LocalizedTextLocale = locale === "zh-CN" ? "zh-CN" : "en-US";
    const mergeLocalizedField = (
      current: LocalizedTextValue | null | undefined,
      nextInput: string,
      maxLength: number,
    ) => {
      const trimmed = nextInput.trim().slice(0, maxLength);
      const map =
        current && typeof current === "object"
          ? normalizeLocalizedTextMap(current, maxLength)
          : current && typeof current === "string" && current.trim()
            ? { [editLoc]: current.trim().slice(0, maxLength) }
            : {};
      if (trimmed) {
        map[editLoc] = trimmed;
      } else {
        delete map[editLoc];
      }
      return Object.keys(map).length > 0 ? map : null;
    };
    setBusyId(id);
    try {
      await adminApiGateway.patch(adminApiGateway.paths.newArrivalCampaign(id), {
        customTitle: mergeLocalizedField(existing?.customTitle, draft.title, 120),
        customBody: mergeLocalizedField(existing?.customBody, draft.body, 240),
      });
      if (!mountedRef.current) return;
      showToast(t("admin.arrivals.copySaved"));
      await loadSummary();
    } catch {
      if (mountedRef.current) {
        showToast(t("admin.arrivals.actionFailed"), { variant: "error" });
      }
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  }

  async function triggerSendNow(id: string) {
    setBusyId(id);
    try {
      await adminApiGateway.post(
        adminApiGateway.paths.newArrivalCampaignSendNow(id),
        {},
      );
      if (!mountedRef.current) return;
      showToast(t("admin.arrivals.sentNowToast"));
      await loadSummary();
    } catch {
      if (mountedRef.current) {
        showToast(t("admin.arrivals.actionFailed"), { variant: "error" });
      }
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  }

  async function cancelCampaign(id: string) {
    setBusyId(id);
    try {
      await adminApiGateway.post(
        adminApiGateway.paths.newArrivalCampaignCancel(id),
        {},
      );
      if (!mountedRef.current) return;
      showToast(t("admin.arrivals.cancelledToast"));
      await loadSummary();
    } catch {
      if (mountedRef.current) {
        showToast(t("admin.arrivals.actionFailed"), { variant: "error" });
      }
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  }

  if (loading && !summary) {
    return <MobileInlineLoading label={t("common.loading")} />;
  }

  if (error && !summary) {
    return (
      <p
        className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive"
        role="alert"
      >
        {error}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <Card className="flex flex-col gap-3 p-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <h2 className="m-0 text-sm font-semibold text-foreground">
              {t("admin.arrivals.heading")}
            </h2>
            <p className="m-0 text-xs text-muted-foreground">
              {t("admin.arrivals.subheading")}
            </p>
          </div>
          <Button
            disabled={testingPush}
            size="sm"
            type="button"
            variant="outline"
            onClick={() => void sendTestNotification()}
          >
            <BellRing className="size-3.5" />
            {t("admin.arrivals.testPushBtn")}
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="rounded-[var(--ac-panel-radius)] border border-border bg-muted/30 p-2.5">
            <span className="block text-[11px] text-muted-foreground">
              {t("admin.arrivals.optedInVisitors")}
            </span>
            <strong className="mt-0.5 block text-base font-bold text-foreground tabular-nums">
              {summary?.subscriberStats.optedInVisitors ?? 0}
            </strong>
          </div>
          <div className="rounded-[var(--ac-panel-radius)] border border-border bg-muted/30 p-2.5">
            <span className="block text-[11px] text-muted-foreground">
              {t("admin.arrivals.activeDevices")}
            </span>
            <strong className="mt-0.5 block text-base font-bold text-foreground tabular-nums">
              {summary?.subscriberStats.activeDevices ?? 0}
            </strong>
          </div>
        </div>
      </Card>

      <Card className="flex flex-col gap-3 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <strong className="text-xs font-semibold text-foreground">
            {t("admin.arrivals.configTitle")}
          </strong>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {t("admin.arrivals.enabledToggle")}
            </span>
            <Switch
              aria-label={t("admin.arrivals.enabledToggle")}
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 [&>*]:min-w-0">
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
            <span className="truncate">{t("admin.arrivals.windowSeconds")}</span>
            <Input
              max={NEW_ARRIVAL_WINDOW_MAX_SECONDS}
              min={NEW_ARRIVAL_WINDOW_MIN_SECONDS}
              type="number"
              value={windowSeconds}
              onChange={(event) => setWindowSeconds(event.target.value)}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
            <span className="truncate">{t("admin.arrivals.dailyCap")}</span>
            <Input
              max={20}
              min={1}
              type="number"
              value={dailyCap}
              onChange={(event) => setDailyCap(event.target.value)}
            />
          </label>
          <div className="col-span-2 flex flex-wrap gap-1.5 pt-0.5">
            {[90, 300, 600, 1800].map((preset) => (
              <Button
                key={preset}
                size="sm"
                type="button"
                variant={Number(windowSeconds) === preset ? "default" : "outline"}
                onClick={() => setWindowSeconds(String(preset))}
              >
                {preset}s
              </Button>
            ))}
          </div>
        </div>

        <div className="flex justify-end">
          <Button
            disabled={savingConfig}
            size="sm"
            type="button"
            onClick={() => void saveConfig()}
          >
            {savingConfig ? t("common.loading") : t("admin.arrivals.saveConfig")}
          </Button>
        </div>
      </Card>

      {!summary?.campaigns.length ? (
        <MobileInlineEmpty title={t("admin.arrivals.empty")} />
      ) : (
        <div className="flex flex-col gap-2.5">
          {summary.campaigns.map((campaign) => {
            const draft = draftCopies[campaign.id] ?? { title: "", body: "" };
            const isPendingWindow = campaign.status === "pending_window";
            const busy = busyId === campaign.id;
            return (
              <Card key={campaign.id} className="flex flex-col gap-2.5 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={isPendingWindow ? "brand" : "secondary"}>
                      {t(`admin.arrivals.status.${campaign.status}`)}
                    </Badge>
                    <Badge variant="outline">
                      {t("admin.arrivals.itemCount", { count: campaign.itemCount })}
                    </Badge>
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    {isPendingWindow
                      ? t("admin.arrivals.windowEndsAt", {
                          time: formatDateTime(campaign.windowEndsAt, locale, timeZone),
                        })
                      : formatDateTime(campaign.createdAt, locale, timeZone)}
                  </span>
                </div>

                {campaign.previewItems.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {campaign.previewItems.map((item) => (
                      <Badge key={item.id} variant="outline">
                        {item.name}
                      </Badge>
                    ))}
                  </div>
                ) : null}

                <p className="m-0 text-xs text-muted-foreground tabular-nums">
                  {t("admin.arrivals.metricsLine", {
                    target: campaign.targetAudienceCount,
                    sent: campaign.sentCount,
                    failed: campaign.failedCount,
                    capped: campaign.skippedCapCount,
                    clicks: campaign.clickCount,
                  })}
                </p>

                {isPendingWindow ? (
                  <div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
                    <Input
                      aria-label={t("admin.arrivals.customTitle")}
                      maxLength={120}
                      placeholder={t("admin.arrivals.customTitle")}
                      value={draft.title}
                      onChange={(event) => {
                        const value = event.target.value;
                        setDraftCopies((prev) => ({
                          ...prev,
                          [campaign.id]: {
                            title: value,
                            body: prev[campaign.id]?.body ?? "",
                          },
                        }));
                      }}
                    />
                    <Input
                      aria-label={t("admin.arrivals.customBody")}
                      maxLength={240}
                      placeholder={t("admin.arrivals.customBody")}
                      value={draft.body}
                      onChange={(event) => {
                        const value = event.target.value;
                        setDraftCopies((prev) => ({
                          ...prev,
                          [campaign.id]: {
                            title: prev[campaign.id]?.title ?? "",
                            body: value,
                          },
                        }));
                      }}
                    />
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        disabled={busy}
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() => void saveCampaignCopy(campaign.id)}
                      >
                        {t("admin.arrivals.saveCopy")}
                      </Button>
                      <Button
                        disabled={busy}
                        size="sm"
                        type="button"
                        variant="ghost"
                        onClick={() => void cancelCampaign(campaign.id)}
                      >
                        <X className="size-3.5" />
                        {t("admin.arrivals.cancelBtn")}
                      </Button>
                      <Button
                        disabled={busy}
                        size="sm"
                        type="button"
                        onClick={() => void triggerSendNow(campaign.id)}
                      >
                        <Send className="size-3.5" />
                        {t("admin.arrivals.sendNowBtn")}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
