import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Check, EyeOff, Heart, Lock, MessageSquare, PackageCheck, RotateCcw, Share2, Star, ThumbsDown, ThumbsUp, Users } from "lucide-react";
import { appPaths, type AdminReactionCounts } from "@album-commerce/contracts";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { ImageLightbox } from "@/components/ui/image-lightbox.js";
import { Select } from "@/components/ui/select.js";
import { showToast } from "@/components/ui/toast.js";
import { MobileInlineEmpty } from "@/components/mobile-inline-empty.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { enumLabel, useI18n } from "@/design-system.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { formatDateTime, formatMoney } from "@/lib/locale-format.js";
import { AdminShareDialog, type AdminShareTarget } from "../features/AdminShareDialog.js";
import { AdminPrivateShareDialog, type AdminPrivateShareTarget } from "../features/AdminPrivateShareDialog.js";
import { AdminArrivalsPanel } from "../features/AdminArrivalsPanel.js";
import { AdminVisitorsPage } from "./AdminVisitorsPage.js";
import styles from "../features/admin.module.css";
import type { AdminAlbum, AdminComment, AdminLead, AdminOrder } from "./shared.js";

type FeedKind = "all" | "reactions" | "arrivals" | "album" | "order" | "lead" | "comment" | "visitors";

type AdminReactionSummary = AdminReactionCounts & { total: number };

interface AdminReactionFeedRow {
  id: string;
  reactionType: "like" | "dislike" | "interested" | "favorite";
  targetType: "album" | "product";
  targetId: string;
  targetTitle: string;
  targetSlug: string | null;
  targetStatus: string | null;
  targetVisibility: string | null;
  targetCoverMediaId: string | null;
  visitorTag: string;
  createdAt: string;
  updatedAt: string;
}

interface AdminReactionListResponse {
  items: AdminReactionFeedRow[];
  meta: {
    limit: number;
    total: number;
    hasNext: boolean;
    nextCursor: string | null;
  };
  summary: AdminReactionSummary;
}

type AdminAlbumFeedRow = AdminAlbum & {
  createdAt?: string;
  updatedAt?: string;
};

type FeedItem =
  | { kind: "album"; id: string; timestamp: string; album: AdminAlbumFeedRow }
  | { kind: "order"; id: string; timestamp: string; order: AdminOrder }
  | { kind: "lead"; id: string; timestamp: string; lead: AdminLead }
  | { kind: "comment"; id: string; timestamp: string; comment: AdminComment };

const FEED_TABS = new Set<FeedKind>([
  "all",
  "reactions",
  "album",
  "order",
  "lead",
  "comment",
  "visitors",
  "arrivals",
]);

function parseFeedTab(rawTab: string | null): FeedKind {
  if (rawTab && FEED_TABS.has(rawTab as FeedKind)) {
    return rawTab as FeedKind;
  }
  return "all";
}

/** 商家端经营动态流：按时间倒序聚合相册、订单、询盘与评论动态，支持筛选与快捷处理。 */
export function AdminFeedPage() {
  const { locale, timeZone, t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const filter = parseFeedTab(searchParams.get("tab"));
  const setFilter = (nextTab: FeedKind) => {
    const next = new URLSearchParams(searchParams);
    if (nextTab === "all") {
      next.delete("tab");
    } else {
      next.set("tab", nextTab);
    }
    setSearchParams(next, { replace: true });
  };
  const [albums, setAlbums] = useState<AdminAlbumFeedRow[]>([]);
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [leads, setLeads] = useState<AdminLead[]>([]);
  const [comments, setComments] = useState<AdminComment[]>([]);
  const [reactionItems, setReactionItems] = useState<AdminReactionFeedRow[]>([]);
  const [reactionMeta, setReactionMeta] = useState<{
    limit: number;
    total: number;
    hasNext: boolean;
    nextCursor: string | null;
  }>({ limit: 20, total: 0, hasNext: false, nextCursor: null });
  const [reactionSummary, setReactionSummary] = useState<AdminReactionSummary>({
    like: 0,
    dislike: 0,
    interested: 0,
    favorite: 0,
    total: 0,
  });
  const [reactionTypeFilter, setReactionTypeFilter] = useState("");
  const [reactionTargetTypeFilter, setReactionTargetTypeFilter] = useState("");
  const [reactionCursorStack, setReactionCursorStack] = useState<Array<string | null>>([null]);
  const [reactionPageIndex, setReactionPageIndex] = useState(0);
  const [reactionPageSize, setReactionPageSize] = useState(20);
  const resetReactionPagination = () => {
    setReactionCursorStack([null]);
    setReactionPageIndex(0);
  };
  const [reactionsLoading, setReactionsLoading] = useState(false);
  const [reactionsError, setReactionsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<AdminShareTarget | null>(null);
  const [privateShareTarget, setPrivateShareTarget] = useState<AdminPrivateShareTarget | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null);

  const loadFeed = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const [loadedAlbums, loadedOrders, loadedLeads, loadedComments, loadedReactions] =
        await Promise.all([
          adminApiGateway.getAlbums<AdminAlbumFeedRow[]>({ signal }),
          adminApiGateway.get<AdminOrder[]>(adminApiGateway.paths.orders, { signal }),
          adminApiGateway.get<AdminLead[]>(adminApiGateway.paths.leads, { signal }),
          adminApiGateway.get<AdminComment[]>(adminApiGateway.paths.comments, { signal }),
          adminApiGateway
            .get<AdminReactionListResponse>(
              adminApiGateway.withQuery(adminApiGateway.paths.reactions, {
                limit: 1,
              }),
              { signal },
            )
            .catch(() => null),
        ]);
      if (signal?.aborted) return;
      setAlbums(loadedAlbums);
      setOrders(loadedOrders);
      setLeads(loadedLeads);
      setComments(loadedComments);
      if (loadedReactions?.summary) {
        setReactionSummary(loadedReactions.summary);
      }
      setError(null);
    } catch (reason: unknown) {
      if (
        signal?.aborted ||
        (reason instanceof DOMException && reason.name === "AbortError")
      ) {
        return;
      }
      setError(t("admin.feed.loadFailed"));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadFeed(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadFeed]);

  useEffect(() => {
    if (filter !== "reactions") return;
    const controller = new AbortController();
    const activeCursor = reactionCursorStack[reactionPageIndex] ?? null;
    setReactionsLoading(true);
    void adminApiGateway
      .get<AdminReactionListResponse>(
        adminApiGateway.withQuery(adminApiGateway.paths.reactions, {
          reactionType: reactionTypeFilter || undefined,
          targetType: reactionTargetTypeFilter || undefined,
          cursor: activeCursor || undefined,
          limit: reactionPageSize,
        }),
        { signal: controller.signal },
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setReactionItems(res.items ?? []);
        if (res.meta) {
          setReactionMeta(res.meta);
          if (res.meta.nextCursor) {
            setReactionCursorStack((prev) => {
              const next = prev.slice(0, reactionPageIndex + 1);
              next[reactionPageIndex + 1] = res.meta.nextCursor;
              return next;
            });
          }
        }
        if (res.summary) setReactionSummary(res.summary);
        setReactionsError(null);
      })
      .catch((reason: unknown) => {
        if (
          controller.signal.aborted ||
          (reason instanceof DOMException && reason.name === "AbortError")
        ) {
          return;
        }
        setReactionsError(t("admin.feed.reactionsLoadFailed"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setReactionsLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [
    filter,
    reactionPageIndex,
    reactionPageSize,
    reactionTargetTypeFilter,
    reactionTypeFilter,
  ]);

  const timeline = useMemo<FeedItem[]>(() => {
    const items: FeedItem[] = [
      ...albums.map((album) => ({
        kind: "album" as const,
        id: `album:${album.id}`,
        timestamp: album.updatedAt ?? album.createdAt ?? "",
        album,
      })),
      ...orders.map((order) => ({
        kind: "order" as const,
        id: `order:${order.id}`,
        timestamp: order.createdAt,
        order,
      })),
      ...leads.map((lead) => ({
        kind: "lead" as const,
        id: `lead:${lead.id}`,
        timestamp: lead.createdAt,
        lead,
      })),
      ...comments.map((comment) => ({
        kind: "comment" as const,
        id: `comment:${comment.id}`,
        timestamp: comment.createdAt,
        comment,
      })),
    ];
    return items.sort((a, b) => {
      const ta = a.timestamp ? Date.parse(a.timestamp) : 0;
      const tb = b.timestamp ? Date.parse(b.timestamp) : 0;
      return tb - ta;
    });
  }, [albums, comments, leads, orders]);

  const visibleItems = useMemo(
    () => (filter === "all" ? timeline : timeline.filter((item) => item.kind === filter)),
    [filter, timeline],
  );

  async function acceptOrder(orderId: string) {
    setBusyId(`order:${orderId}`);
    try {
      await adminApiGateway.patch(adminApiGateway.paths.order(orderId), {
        status: "accepted",
      });
      setOrders((current) =>
        current.map((item) =>
          item.id === orderId ? { ...item, status: "accepted" } : item,
        ),
      );
      showToast(t("admin.orders.orderAcceptedToast"));
    } catch {
      showToast(t("admin.orders.orderUpdateFailed"), { variant: "error" });
    } finally {
      setBusyId(null);
    }
  }

  // 询盘状态双态切换：支持在“未联系 (new)”与“已联系 (contacted)”之间正反回退
  async function toggleLeadContactStatus(lead: AdminLead) {
    const nextStatus: AdminLead["status"] =
      lead.status === "contacted" ? "new" : "contacted";
    setBusyId(`lead:${lead.id}`);
    try {
      await adminApiGateway.patch(adminApiGateway.paths.lead(lead.id), {
        status: nextStatus,
      });
      setLeads((current) =>
        current.map((item) =>
          item.id === lead.id ? { ...item, status: nextStatus } : item,
        ),
      );
      showToast(t("admin.leads.updated"));
    } catch {
      showToast(t("admin.leads.updateFailed"), { variant: "error" });
    } finally {
      setBusyId(null);
    }
  }

  async function moderateComment(commentId: string, action: "approve" | "hide") {
    setBusyId(`comment:${commentId}`);
    try {
      await adminApiGateway.post(
        adminApiGateway.paths.commentAction(commentId, action),
      );
      setComments((current) =>
        current.map((item) =>
          item.id === commentId
            ? { ...item, status: action === "approve" ? "approved" : "hidden" }
            : item,
        ),
      );
      showToast(
        action === "approve"
          ? t("admin.comments.approved")
          : t("admin.comments.hidden"),
      );
    } catch {
      showToast(t("admin.comments.moderationFailed"), { variant: "error" });
    } finally {
      setBusyId(null);
    }
  }

  const filterTabs: Array<{ key: FeedKind; label: string; count?: number }> = [
    { key: "all", label: t("admin.feed.filterAll"), count: timeline.length },
    { key: "reactions", label: t("admin.feed.filterReactions"), count: reactionSummary.total },
    { key: "arrivals", label: t("admin.feed.filterArrivals") },
    { key: "album", label: t("admin.feed.filterAlbums"), count: albums.length },
    { key: "order", label: t("admin.feed.filterOrders"), count: orders.length },
    { key: "lead", label: t("admin.feed.filterLeads"), count: leads.length },
    { key: "comment", label: t("admin.feed.filterComments"), count: comments.length },
    { key: "visitors", label: t("nav.visitorsTab") },
  ];

  const {
    pagedItems: pagedFeedItems,
    paginationProps: feedPaginationProps,
  } = useListPagination(visibleItems, 20);

  return (
    <main className={`${styles.mobilePage} @container`}>
      <div className="flex flex-wrap items-center gap-1.5" role="tablist">
        {filterTabs.map((tab) => {
          const active = filter === tab.key;
          return (
            <Button
              key={tab.key}
              aria-selected={active}
              role="tab"
              size="sm"
              type="button"
              variant={active ? "default" : "outline"}
              onClick={() => setFilter(tab.key)}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined ? (
                <span className="ml-1 text-[11px] opacity-95 tabular-nums">
                  {tab.count}
                </span>
              ) : null}
            </Button>
          );
        })}
      </div>

      {filter === "visitors" ? (
        <AdminVisitorsPage />
      ) : filter === "arrivals" ? (
        <AdminArrivalsPanel />
      ) : filter === "reactions" ? (
        <div className="flex flex-col gap-3">
          <div
            className="grid grid-cols-2 divide-x divide-y divide-border rounded-[var(--ac-panel-radius)] border border-border bg-card @xl:grid-cols-4 @xl:divide-y-0"
            data-testid="admin-feed-reactions-summary"
          >
            {(
              [
                { key: "like", label: t("common.like"), Icon: ThumbsUp, count: reactionSummary.like },
                { key: "interested", label: t("common.interested"), Icon: Heart, count: reactionSummary.interested },
                { key: "favorite", label: t("common.favorite"), Icon: Star, count: reactionSummary.favorite },
                { key: "dislike", label: t("common.dislike"), Icon: ThumbsDown, count: reactionSummary.dislike },
              ] as const
            ).map(({ key, label, Icon, count }) => (
              <div key={key} className="flex items-center justify-between gap-2 px-3 py-2.5">
                <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Icon aria-hidden="true" className={key === "dislike" ? "size-3.5 text-destructive" : "size-3.5"} />
                  <span className="truncate">{label}</span>
                </span>
                <strong className={key === "dislike" ? "text-sm font-semibold tabular-nums text-destructive" : "text-sm font-semibold tabular-nums text-foreground"}>
                  {count}
                </strong>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t("admin.feed.reactionTypeFilter")}
              <Select
                aria-label={t("admin.feed.reactionTypeFilter")}
                data-testid="admin-feed-reaction-type-filter"
                value={reactionTypeFilter}
                onChange={(event) => {
                  setReactionTypeFilter(event.target.value);
                  resetReactionPagination();
                }}
              >
                <option value="">{t("admin.common.all")}</option>
                <option value="like">{t("common.like")}</option>
                <option value="interested">{t("common.interested")}</option>
                <option value="favorite">{t("common.favorite")}</option>
                <option value="dislike">{t("common.dislike")}</option>
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t("admin.feed.reactionTargetFilter")}
              <Select
                aria-label={t("admin.feed.reactionTargetFilter")}
                data-testid="admin-feed-reaction-target-filter"
                value={reactionTargetTypeFilter}
                onChange={(event) => {
                  setReactionTargetTypeFilter(event.target.value);
                  resetReactionPagination();
                }}
              >
                <option value="">{t("admin.common.all")}</option>
                <option value="album">{t("admin.feed.reactionTargetAlbum")}</option>
                <option value="product">{t("admin.feed.reactionTargetProduct")}</option>
              </Select>
            </label>
          </div>

          {reactionsError ? (
            <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
              {reactionsError}
            </p>
          ) : null}

          {reactionsLoading ? (
            <MobileInlineLoading label={t("common.loading")} />
          ) : reactionItems.length === 0 ? (
            <MobileInlineEmpty title={t("admin.feed.reactionsEmpty")} />
          ) : (
            <div className="flex flex-col gap-3" data-testid="admin-feed-reactions-list">
              {reactionItems.map((reactionItem) => {
                const coverUrl = reactionItem.targetCoverMediaId
                  ? adminApiGateway.paths.mediaPreview(reactionItem.targetCoverMediaId, "medium")
                  : null;
                const ReactionIcon =
                  reactionItem.reactionType === "like"
                    ? ThumbsUp
                    : reactionItem.reactionType === "dislike"
                      ? ThumbsDown
                      : reactionItem.reactionType === "interested"
                        ? Heart
                        : Star;
                const reactionLabel =
                  reactionItem.reactionType === "like"
                    ? t("common.like")
                    : reactionItem.reactionType === "dislike"
                      ? t("common.dislike")
                      : reactionItem.reactionType === "interested"
                        ? t("common.interested")
                        : t("common.favorite");
                const editTo =
                  reactionItem.targetType === "album"
                    ? appPaths.adminAlbumEdit(reactionItem.targetId)
                    : appPaths.adminProductEdit(reactionItem.targetId);
                return (
                  <Card key={reactionItem.id} className="flex flex-col gap-3 p-3.5">
                    <div className="flex items-start gap-3">
                      {coverUrl ? (
                        <button
                          aria-label={reactionItem.targetTitle}
                          className="size-14 shrink-0 cursor-zoom-in overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-transparent p-0"
                          type="button"
                          onClick={() =>
                            setLightboxImage({
                              src: coverUrl,
                              alt: reactionItem.targetTitle,
                            })
                          }
                        >
                          <img
                            alt={reactionItem.targetTitle}
                            className="size-full object-cover"
                            loading="lazy"
                            src={coverUrl}
                          />
                        </button>
                      ) : (
                        <div className="flex size-14 shrink-0 items-center justify-center rounded-[var(--ac-panel-radius)] border border-border bg-muted text-xs text-muted-foreground">
                          {reactionItem.targetType === "album"
                            ? t("admin.feed.reactionTargetAlbum")
                            : t("admin.feed.reactionTargetProduct")}
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <Badge
                              className={reactionItem.reactionType === "dislike" ? "bg-destructive/10" : undefined}
                              variant={reactionItem.reactionType === "dislike" ? "destructive" : "secondary"}
                            >
                              <ReactionIcon aria-hidden="true" className="size-3 shrink-0" />
                              <span>{reactionLabel}</span>
                            </Badge>
                            <Badge variant="outline">
                              {reactionItem.targetType === "album"
                                ? t("admin.feed.reactionTargetAlbum")
                                : t("admin.feed.reactionTargetProduct")}
                            </Badge>
                          </div>
                          <span className="text-[11px] text-muted-foreground">
                            {formatDateTime(reactionItem.updatedAt, locale, timeZone)}
                          </span>
                        </div>
                        <Link
                          className="block truncate text-sm font-semibold text-foreground no-underline hover:underline"
                          to={editTo}
                        >
                          {reactionItem.targetTitle}
                        </Link>
                        <p className="m-0 text-xs text-muted-foreground">
                          {t("admin.feed.reactionVisitor", { tag: reactionItem.visitorTag })}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <Button asChild size="sm" variant="outline">
                        <Link to={editTo}>{t("common.edit")}</Link>
                      </Button>
                      {reactionItem.targetStatus === "published" && reactionItem.targetSlug ? (
                        reactionItem.targetType === "album" &&
                        reactionItem.targetVisibility === "private" ? (
                          <Button
                            size="sm"
                            type="button"
                            variant="outline"
                            onClick={() =>
                              setPrivateShareTarget({
                                id: reactionItem.targetId,
                                title: reactionItem.targetTitle,
                                slug: reactionItem.targetSlug!,
                                coverUrl,
                              })
                            }
                          >
                            <Lock className="size-3.5" />
                            <span>{t("admin.albums.privateShareBtn")}</span>
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            type="button"
                            variant="outline"
                            onClick={() =>
                              setShareTarget({
                                targetType: reactionItem.targetType,
                                targetKey: reactionItem.targetSlug!,
                                title: reactionItem.targetTitle,
                                coverUrl,
                              })
                            }
                          >
                            <Share2 className="size-3.5" />
                            <span>{t("common.share")}</span>
                          </Button>
                        )
                      ) : null}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}

          {!reactionsLoading && reactionMeta.total > 0 ? (
            <PaginationBar
              page={reactionPageIndex + 1}
              pageSize={reactionPageSize}
              pageSizeOptions={[10, 20, 50]}
              totalItems={reactionMeta.total}
              totalPages={Math.max(
                reactionPageIndex + (reactionMeta.hasNext ? 2 : 1),
                1,
              )}
              onPageChange={(nextPage) => {
                const targetIndex = Math.max(0, nextPage - 1);
                if (targetIndex < reactionCursorStack.length) {
                  setReactionPageIndex(targetIndex);
                }
              }}
              onPageSizeChange={(nextSize) => {
                setReactionPageSize(nextSize);
                resetReactionPagination();
              }}
            />
          ) : null}
        </div>
      ) : (
        <>
          {error ? (
        <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      {loading ? (
        <MobileInlineLoading label={t("common.loading")} />
      ) : visibleItems.length === 0 ? (
        <MobileInlineEmpty title={t("admin.feed.empty")} />
      ) : (
        <div className="flex flex-col gap-3">
          {pagedFeedItems.map((item) => {
            if (item.kind === "album") {
              const { album } = item;
              const coverUrl = album.coverMediaId
                ? adminApiGateway.paths.mediaPreview(album.coverMediaId, "medium")
                : null;
              return (
                <Card key={item.id} className="flex flex-col gap-3 p-3.5">
                  <div className="flex items-start gap-3">
                    {coverUrl ? (
                      <button
                        aria-label={album.title}
                        className="size-14 shrink-0 cursor-zoom-in overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-transparent p-0"
                        type="button"
                        onClick={() => setLightboxImage({ src: coverUrl, alt: album.title })}
                      >
                        <img
                          alt={album.title}
                          className="size-full object-cover"
                          loading="lazy"
                          src={coverUrl}
                        />
                      </button>
                    ) : (
                      <div className="flex size-14 shrink-0 items-center justify-center rounded-[var(--ac-panel-radius)] border border-border bg-muted text-xs text-muted-foreground">
                        {t("nav.albums")}
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <Badge variant="secondary">{t("admin.feed.typeAlbum")}</Badge>
                          <Badge variant="outline">{enumLabel("publishStatus", album.status)}</Badge>
                        </div>
                        {item.timestamp ? (
                          <span className="text-[11px] text-muted-foreground">
                            {formatDateTime(item.timestamp, locale, timeZone)}
                          </span>
                        ) : null}
                      </div>
                      <h2 className="m-0 truncate text-sm font-semibold text-foreground">
                        {album.title}
                      </h2>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button asChild size="sm" variant="outline">
                      <Link to={appPaths.adminAlbumEdit(album.id)}>
                        {t("common.edit")}
                      </Link>
                    </Button>
                    {album.visibility === "private" ? (
                      <Button
                        disabled={album.status !== "published"}
                        size="sm"
                        title={album.status !== "published" ? t("admin.albums.shareRequiresPublished") : undefined}
                        type="button"
                        variant="outline"
                        onClick={() =>
                          setPrivateShareTarget({
                            id: album.id,
                            title: album.title,
                            slug: album.slug,
                            coverUrl,
                          })
                        }
                      >
                        <Lock className="size-3.5" />
                        <span>{t("admin.albums.privateShareBtn")}</span>
                      </Button>
                    ) : (
                      <Button
                        disabled={album.status !== "published"}
                        size="sm"
                        title={album.status !== "published" ? t("admin.albums.shareRequiresPublished") : undefined}
                        type="button"
                        variant="outline"
                        onClick={() =>
                          setShareTarget({
                            targetType: "album",
                            targetKey: album.slug,
                            title: album.title,
                            coverUrl,
                          })
                        }
                      >
                        <Share2 className="size-3.5" />
                        <span>{t("common.share")}</span>
                      </Button>
                    )}
                  </div>
                </Card>
              );
            }

            if (item.kind === "order") {
              const { order } = item;
              return (
                <Card key={item.id} className="flex flex-col gap-2.5 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Badge variant="secondary">
                        <PackageCheck className="mr-1 size-3" />
                        {t("admin.feed.typeOrder")}
                      </Badge>
                      <Badge variant="outline">{enumLabel("orderStatus", order.status)}</Badge>
                      <Badge variant="outline">{enumLabel("paymentStatus", order.paymentStatus)}</Badge>
                    </div>
                    <span className="text-[11px] text-muted-foreground">
                      {formatDateTime(order.createdAt, locale, timeZone)}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <strong className="truncate text-sm text-foreground">
                      {order.name || order.contact}
                    </strong>
                    <span className="text-sm font-semibold text-foreground tabular-nums">
                      {formatMoney(order.totalAmount, order.currency, locale)}
                    </span>
                  </div>
                  <p className="m-0 text-xs text-muted-foreground">{order.contact}</p>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {order.status === "submitted" ? (
                      <Button
                        disabled={busyId === item.id}
                        size="sm"
                        type="button"
                        onClick={() => void acceptOrder(order.id)}
                      >
                        <Check className="size-3.5" />
                        <span>{t("admin.feed.acceptOrder")}</span>
                      </Button>
                    ) : null}
                    <Button asChild size="sm" variant="outline">
                      <Link to={appPaths.adminOrders()}>{t("admin.feed.viewDetails")}</Link>
                    </Button>
                  </div>
                </Card>
              );
            }

            if (item.kind === "lead") {
              const { lead } = item;
              return (
                <Card key={item.id} className="flex flex-col gap-2.5 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Badge variant="secondary">
                        <Users className="mr-1 size-3" />
                        {t("admin.feed.typeLead")}
                      </Badge>
                      <Badge variant="outline">{enumLabel("leadStatus", lead.status)}</Badge>
                    </div>
                    <span className="text-[11px] text-muted-foreground">
                      {formatDateTime(lead.createdAt, locale, timeZone)}
                    </span>
                  </div>
                  <strong className="truncate text-sm text-foreground">
                    {lead.name || lead.contact}
                  </strong>
                  <p className="m-0 text-xs text-muted-foreground">{lead.contact}</p>
                  {lead.message ? (
                    <p className="m-0 line-clamp-2 text-xs text-foreground">{lead.message}</p>
                  ) : null}
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {lead.status === "new" || lead.status === "contacted" ? (
                      <Button
                        data-testid={`feed-lead-toggle-${lead.id}`}
                        disabled={busyId === item.id}
                        size="sm"
                        type="button"
                        variant={lead.status === "contacted" ? "secondary" : "default"}
                        onClick={() => void toggleLeadContactStatus(lead)}
                      >
                        {lead.status === "contacted" ? (
                          <RotateCcw className="size-3.5" />
                        ) : (
                          <Check className="size-3.5" />
                        )}
                        <span>
                          {lead.status === "contacted"
                            ? t("admin.feed.revertToNew")
                            : t("admin.feed.markContacted")}
                        </span>
                      </Button>
                    ) : null}
                    <Button asChild size="sm" variant="outline">
                      <Link
                        to={`${appPaths.adminLeads()}?status=${encodeURIComponent(lead.status)}&targetType=${encodeURIComponent(lead.targetType)}&leadId=${encodeURIComponent(lead.id)}&q=${encodeURIComponent(lead.contact)}`}
                      >
                        {t("admin.feed.viewDetails")}
                      </Link>
                    </Button>
                  </div>
                </Card>
              );
            }

            const { comment } = item;
            return (
              <Card key={item.id} className="flex flex-col gap-2.5 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Badge variant="secondary">
                      <MessageSquare className="mr-1 size-3" />
                      {t("admin.feed.typeComment")}
                    </Badge>
                    <Badge variant="outline">{enumLabel("commentStatus", comment.status)}</Badge>
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    {formatDateTime(comment.createdAt, locale, timeZone)}
                  </span>
                </div>
                <strong className="truncate text-sm text-foreground">
                  {comment.displayName}
                  {comment.targetTitle ? ` · ${comment.targetTitle}` : ""}
                </strong>
                <p className="m-0 line-clamp-2 text-xs text-foreground">{comment.body}</p>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {comment.status !== "approved" ? (
                    <Button
                      disabled={busyId === item.id}
                      size="sm"
                      type="button"
                      onClick={() => void moderateComment(comment.id, "approve")}
                    >
                      <Check className="size-3.5" />
                      <span>{t("admin.comments.approve")}</span>
                    </Button>
                  ) : null}
                  {comment.status !== "hidden" ? (
                    <Button
                      disabled={busyId === item.id}
                      size="sm"
                      type="button"
                      variant="outline"
                      onClick={() => void moderateComment(comment.id, "hide")}
                    >
                      <EyeOff className="size-3.5" />
                      <span>{t("admin.comments.hide")}</span>
                    </Button>
                  ) : null}
                  <Button asChild size="sm" variant="outline">
                    <Link to={appPaths.adminComments()}>{t("admin.feed.viewDetails")}</Link>
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {!loading && visibleItems.length > 0 ? (
        <PaginationBar {...feedPaginationProps} />
      ) : null}
        </>
      )}

      <AdminShareDialog
        target={shareTarget}
        onClose={() => setShareTarget(null)}
      />
      <AdminPrivateShareDialog
        target={privateShareTarget}
        onClose={() => setPrivateShareTarget(null)}
        onOpenPosterShare={(nextTarget) => setShareTarget(nextTarget)}
      />
      <ImageLightbox
        alt={lightboxImage?.alt ?? ''}
        closeLabel={t("common.close")}
        open={Boolean(lightboxImage)}
        src={lightboxImage?.src}
        testId="admin-feed-image-lightbox"
        title={lightboxImage?.alt ?? ''}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setLightboxImage(null);
        }}
      />
    </main>
  );
}

export default AdminFeedPage;
