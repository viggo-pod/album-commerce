import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Share2 } from "lucide-react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { SearchInput } from "@/components/search-input.js";
import { Select } from "@/components/ui/select.js";
import { StatusBanner } from "@/components/status-banner.js";
import { showToast } from "@/components/ui/toast.js";
import { SelectWithAdd } from "@/components/select-with-add.js";
import { formatSocialPlatformLabel } from "@/components/social-links-editor.js";
import { resolveSocialContactAction } from "@album-commerce/contracts";
import { MobileInlineEmpty } from "@/components/mobile-inline-empty.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { useI18n } from "@/design-system.js";
import { useDebouncedValue } from "@/state/useDebouncedValue.js";
import { usePayloadIdempotencyKey } from "@/state/useIdempotencyKey.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { copyShareText } from "@/lib/file-sharing.js";
import { formatDateTime } from "@/lib/locale-format.js";
import type {
  AdminAlbum,
  AdminPricingGroup,
} from "./shared.js";

interface AdminVisitorProfile {
  handle: string;
  displayName: string;
  socialLinks: Array<{ platform: string; handleOrUrl: string }>;
  createdAt: string;
}

/** 商家端访客通讯录：聚焦展示站内访客档案（handle、昵称、社交外链）并支持生成分组定价私密分享链接。 */
export function AdminVisitorsPage() {
  const { locale, timeZone, t } = useI18n();
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearchQuery, flushSearchQuery, searchQueryRevision] = useDebouncedValue(searchQuery, 600);
  const didMountSearchRef = useRef(false);
  const [visitors, setVisitors] = useState<AdminVisitorProfile[]>([]);
  const [albums, setAlbums] = useState<AdminAlbum[]>([]);
  const [pricingGroups, setPricingGroups] = useState<AdminPricingGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const shareIdem = usePayloadIdempotencyKey();

  const [shareVisitor, setShareVisitor] = useState<AdminVisitorProfile | null>(null);
  const [shareAlbumId, setShareAlbumId] = useState("");
  const [sharePricingGroupId, setSharePricingGroupId] = useState("");
  const [shareDays, setShareDays] = useState("7");
  const [creatingShare, setCreatingShare] = useState(false);
  const [createdShareLink, setCreatedShareLink] = useState<string | null>(null);

  const loadDirectory = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const [
        loadedVisitorsRes,
        loadedAlbums,
        loadedGroups,
      ] = await Promise.all([
        adminApiGateway
          .get<{ items: AdminVisitorProfile[] }>(adminApiGateway.paths.visitors, {
            signal,
          })
          .catch(() => ({ items: [] })),
        adminApiGateway.getAlbums<AdminAlbum[]>({ signal }),
        adminApiGateway.get<AdminPricingGroup[]>(adminApiGateway.paths.pricingGroups, { signal }),
      ]);
      if (signal?.aborted) return;
      setVisitors(loadedVisitorsRes.items ?? []);
      setAlbums(loadedAlbums);
      setPricingGroups(loadedGroups);
      setError(null);
    } catch (reason: unknown) {
      if (
        signal?.aborted ||
        (reason instanceof DOMException && reason.name === "AbortError")
      ) {
        return;
      }
      setError(t("admin.visitors.loadFailed"));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    const controller = new AbortController();
    void loadDirectory(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadDirectory]);

  useEffect(() => {
    // 跳过首屏重复请求；后续每次点击右侧搜索图标或按回车均重新拉取访客列表并立即应用检索词
    if (!didMountSearchRef.current) {
      didMountSearchRef.current = true;
      return;
    }
    const controller = new AbortController();
    void loadDirectory(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadDirectory, searchQueryRevision]);

  const sortedVisitors = useMemo(
    () =>
      [...visitors].sort(
        (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
      ),
    [visitors],
  );

  const visibleVisitors = useMemo(() => {
    const keyword = debouncedSearchQuery.trim().toLowerCase();
    if (!keyword) return sortedVisitors;
    return sortedVisitors.filter((visitor) => {
      const socialText = visitor.socialLinks
        .map(
          (link) =>
            `${link.platform} ${formatSocialPlatformLabel(link.platform, locale)} ${link.handleOrUrl}`,
        )
        .join(" ")
        .toLowerCase();
      return (
        visitor.displayName.toLowerCase().includes(keyword) ||
        visitor.handle.toLowerCase().includes(keyword) ||
        socialText.includes(keyword)
      );
    });
  }, [debouncedSearchQuery, locale, sortedVisitors]);

  const privateAlbums = useMemo(
    () =>
      albums.filter(
        (album) => album.status === "published" && album.visibility === "private",
      ),
    [albums],
  );
  const {
    setPage: setVisitorPage,
    pagedItems: pagedVisitors,
    paginationProps: visitorPaginationProps,
  } = useListPagination(visibleVisitors, 20);

  function openShareModal(visitor: AdminVisitorProfile) {
    setShareVisitor(visitor);
    setCreatedShareLink(null);
    setShareAlbumId(privateAlbums[0]?.id ?? "");
    setSharePricingGroupId("");
    setShareDays("7");
  }

  async function handleCreatePrivateShare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!shareAlbumId || creatingShare) return;
    setCreatingShare(true);
    try {
      const days = Math.max(1, Number(shareDays) || 7);
      const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
      const payload = {
        expiresAt,
        pricingGroupId: sharePricingGroupId || null,
      };
      const created = await adminApiGateway.postIdempotent<{ url: string; shortCode?: string }>(
        adminApiGateway.paths.albumShareLinks(shareAlbumId),
        payload,
        shareIdem.getKey({ visitorHandle: shareVisitor?.handle, albumId: shareAlbumId, ...payload }),
      );
      shareIdem.reset();
      const linkText = created.shortCode
        ? `${window.location.origin}/to?code=${created.shortCode}`
        : created.url;
      await copyShareText(linkText);
      showToast(t("admin.visitors.linkCopied"));
      // 访客有 WhatsApp/Email 联系方式时保留弹窗，提供一键直发入口
      const directChannels = (shareVisitor?.socialLinks ?? []).filter(
        (link) => link.platform === "WhatsApp" || link.platform === "Email",
      );
      if (directChannels.length > 0) {
        setCreatedShareLink(linkText);
      } else {
        setShareVisitor(null);
      }
    } catch {
      showToast(t("admin.visitors.linkFailed"), { variant: "error" });
    } finally {
      setCreatingShare(false);
    }
  }

  return (
    <section className="flex flex-col gap-3.5">
      <SearchInput
        ariaLabel={t("admin.visitors.searchAria")}
        asForm
        placeholder={t("admin.visitors.searchPlaceholder")}
        value={searchQuery}
        onChange={(nextValue) => {
          setSearchQuery(nextValue);
          setVisitorPage(1);
        }}
        onSearch={() => {
          flushSearchQuery();
          setVisitorPage(1);
        }}
      />

      {error ? (
        <StatusBanner variant="error">{error}</StatusBanner>
      ) : null}

      {loading ? (
        <MobileInlineLoading label={t("common.loading")} />
      ) : visibleVisitors.length === 0 ? (
        <MobileInlineEmpty title={t("admin.visitors.empty")} />
      ) : (
        <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
          {pagedVisitors.map((visitor) => {
            const primaryContact =
              visitor.socialLinks.find((link) => link.handleOrUrl.trim())?.handleOrUrl.trim() ||
              `ID: ${visitor.handle}`;
            return (
              <Card key={visitor.handle} className="flex flex-col gap-2.5 p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <strong className="block truncate text-sm text-foreground">
                      {visitor.displayName || visitor.handle}
                    </strong>
                    <span className="block truncate text-xs text-muted-foreground">
                      {primaryContact}
                    </span>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    <Badge variant="outline">
                      ID: {visitor.handle}
                    </Badge>
                    <Button
                      size="sm"
                      type="button"
                      variant="outline"
                      onClick={() => openShareModal(visitor)}
                    >
                      <Share2 className="size-3.5" />
                      <span>{t("admin.visitors.sharePrivate")}</span>
                    </Button>
                  </div>
                </div>

                <div
                  className="flex flex-wrap items-center gap-1.5 text-xs"
                  data-slot="visitor-social-links"
                >
                  {visitor.socialLinks.length > 0 ? (
                    visitor.socialLinks.map((link, idx) => {
                      const action = resolveSocialContactAction(link);
                      const valueClass = "min-w-0 truncate text-foreground";
                      return (
                      <span
                        key={`${link.platform}-${idx}`}
                        className="inline-flex max-w-full items-center gap-1 text-xs"
                      >
                        <span
                          className="inline-flex shrink-0 items-center rounded-full border border-[var(--ac-badge-accent-border)] bg-[var(--ac-badge-accent-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ac-badge-accent-fg)] shadow-[var(--ac-shadow-xs)]"
                          data-slot="visitor-social-platform"
                        >
                          {formatSocialPlatformLabel(link.platform, locale)}
                        </span>
                        <span className="text-muted-foreground">:</span>
                        {action?.mode === "url" ? (
                          <a
                            className={`${valueClass} underline underline-offset-2`}
                            data-slot="visitor-social-link"
                            href={action.url}
                            rel="noopener noreferrer"
                            target={/^https?:/i.test(action.url) ? "_blank" : undefined}
                          >
                            {link.handleOrUrl}
                          </a>
                        ) : action?.mode === "copy" ? (
                          <button
                            className={`${valueClass} cursor-pointer border-0 bg-transparent p-0 text-left underline decoration-dotted underline-offset-2`}
                            data-slot="visitor-social-copy"
                            type="button"
                            onClick={() => {
                              void copyShareText(action.copyValue).then(() =>
                                showToast(t("admin.visitors.handleCopied")),
                              );
                            }}
                          >
                            {link.handleOrUrl}
                          </button>
                        ) : (
                          <span className={valueClass}>{link.handleOrUrl}</span>
                        )}
                      </span>
                      );
                    })
                  ) : (
                    <span className="text-muted-foreground">-</span>
                  )}
                </div>

                <span className="text-[11px] text-muted-foreground">
                  {formatDateTime(visitor.createdAt, locale, timeZone)}
                </span>
              </Card>
            );
          })}
        </div>
      )}
      {!loading && visibleVisitors.length > 0 ? (
        <PaginationBar {...visitorPaginationProps} />
      ) : null}

      <Dialog
        open={Boolean(shareVisitor)}
        onOpenChange={(open) => {
          if (!open) setShareVisitor(null);
        }}
      >
        <DialogContent className="w-[min(92vw,26rem)] shadow-[var(--ac-shadow-md)]">
          <DialogHeader className="px-5 py-3.5">
            <DialogTitle className="text-base">
              {t("admin.visitors.shareModalTitle")}
            </DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto p-5">
            <DialogDescription>
              {shareVisitor ? `${shareVisitor.displayName || shareVisitor.handle} (ID: ${shareVisitor.handle})` : ""}
            </DialogDescription>

            {createdShareLink && shareVisitor ? (
              <div className="mt-4 flex flex-col gap-2" data-slot="visitor-direct-send">
                {shareVisitor.socialLinks
                  .filter((link) => link.platform === "WhatsApp" || link.platform === "Email")
                  .map((link, idx) => {
                    const action =
                      link.platform === "Email"
                        ? (() => {
                            const base = resolveSocialContactAction(link);
                            return base?.mode === "url"
                              ? {
                                  url: `${base.url}?subject=${encodeURIComponent(t("admin.visitors.mailSubject"))}&body=${encodeURIComponent(createdShareLink)}`,
                                }
                              : null;
                          })()
                        : (() => {
                            const base = resolveSocialContactAction(link, createdShareLink);
                            return base?.mode === "url" ? { url: base.url } : null;
                          })();
                    if (!action) return null;
                    return (
                      <Button asChild key={`${link.platform}-${idx}`} size="sm" variant="outline">
                        <a href={action.url} rel="noopener noreferrer" target="_blank">
                          {t("admin.visitors.sendVia", {
                            platform: formatSocialPlatformLabel(link.platform, locale),
                          })}
                        </a>
                      </Button>
                    );
                  })}
                <Button size="sm" type="button" variant="ghost" onClick={() => setShareVisitor(null)}>
                  {t("common.close")}
                </Button>
              </div>
            ) : privateAlbums.length === 0 ? (
              <div className="mt-4 flex flex-col gap-3">
                <p className="m-0 text-xs text-muted-foreground">
                  {t("admin.visitors.noPrivateAlbums")}
                </p>
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => setShareVisitor(null)}
                  >
                    {t("common.cancel")}
                  </Button>
                </div>
              </div>
            ) : (
              <form className="mt-3 flex flex-col gap-3" onSubmit={(e) => void handleCreatePrivateShare(e)}>
                <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                  {t("admin.visitors.selectAlbum")}
                  <Select
                    required
                    value={shareAlbumId}
                    onChange={(event) => setShareAlbumId(event.target.value)}
                  >
                    {privateAlbums.map((album) => (
                      <option key={album.id} value={album.id}>
                        {album.title}
                      </option>
                    ))}
                  </Select>
                </label>

                <div className="grid grid-cols-[1.3fr_0.7fr] gap-2 [&>*]:min-w-0">
                  <SelectWithAdd
                    addLabel={t("pricing.createGroupBtn")}
                    inputPlaceholder={t("pricing.groupName")}
                    label={t("admin.visitors.selectPricingGroup")}
                    value={sharePricingGroupId}
                    onAdd={async (newName) => {
                      const created = await adminApiGateway.post<AdminPricingGroup>(
                        adminApiGateway.paths.pricingGroups,
                        { name: newName },
                      );
                      setPricingGroups((current) => [...current, created]);
                      setSharePricingGroupId(created.id);
                      showToast(t("pricing.groupCreated"));
                    }}
                    onChange={(event) => setSharePricingGroupId(event.target.value)}
                  >
                    <option value="">{t("admin.albumEditor.publicBasePrices")}</option>
                    {pricingGroups.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.name}
                      </option>
                    ))}
                  </SelectWithAdd>

                  <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
                    <span className="truncate">{t("admin.visitors.expiresDays")}</span>
                    <Input
                      min="1"
                      max="365"
                      required
                      type="number"
                      value={shareDays}
                      onChange={(event) => setShareDays(event.target.value)}
                    />
                  </label>
                </div>

                <div className="mt-1 flex justify-end gap-2">
                  <Button
                    disabled={creatingShare}
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => setShareVisitor(null)}
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button disabled={creatingShare || !shareAlbumId} size="sm" type="submit">
                    {creatingShare ? t("common.saving") : t("admin.visitors.generateLink")}
                  </Button>
                </div>
              </form>
            )}
            </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
