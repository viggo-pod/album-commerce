import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Archive, Lock, Plus, RotateCcw, Share2, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { FilterCard } from "@/components/filter-card.js";
import { Input } from "@/components/ui/input.js";
import { SearchInput } from "@/components/search-input.js";
import { Select } from "@/components/ui/select.js";
import { showToast } from "@/components/ui/toast.js";
import { useConfirm } from "@/components/ui/confirm-dialog.js";
import { Link, useLocation } from "react-router-dom";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { appPaths } from "@album-commerce/contracts";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { enumLabel, useI18n } from "@/design-system.js";
import { useDebouncedValue } from "@/state/useDebouncedValue.js";
import { usePayloadIdempotencyKey } from "@/state/useIdempotencyKey.js";
import { usePendingKey } from "@/state/usePendingKey.js";
import { AdminShareDialog, type AdminShareTarget } from "../features/AdminShareDialog.js";
import { AdminPrivateShareDialog, type AdminPrivateShareTarget } from "../features/AdminPrivateShareDialog.js";
import { AdminReactionBadges, buildArrivalPublishMessage, type AdminAlbum, type ArrivalPublishResponse } from "./shared.js";

export function AdminAlbumsPage() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const { pendingKey: pendingAlbumId, run: runAlbumAction } = usePendingKey();
  const hasLoadedRef = useRef(false);
  const [albums, setAlbums] = useState<AdminAlbum[]>([]);
  const [title, setTitle] = useState('');
  const [query, setQuery] = useState('');
  const [debouncedQuery, flushQuery, queryRevision] = useDebouncedValue(query, 1000);
  const [statusFilter, setStatusFilter] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [notifySubscribers, setNotifySubscribers] = useState(true);
  const [shareTarget, setShareTarget] = useState<AdminShareTarget | null>(null);
  const [privateShareTarget, setPrivateShareTarget] = useState<AdminPrivateShareTarget | null>(null);
  const createIdem = usePayloadIdempotencyKey();
  const {
    pagedItems: pagedAlbums,
    paginationProps: albumPaginationProps,
  } = useListPagination(albums, 20);
  const albumLoadSeqRef = useRef(0);
  const load = (signal?: AbortSignal) => {
    const seq = ++albumLoadSeqRef.current;
    // 仅首次加载展示占位；搜索与筛选期间保持已有列表，避免闪屏
    if (hasLoadedRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    void adminApiGateway.get<AdminAlbum[]>(
      adminApiGateway.withQuery(adminApiGateway.paths.albums, { q: debouncedQuery, status: statusFilter }),
      { signal },
    )
      .then((loaded) => {
        if (!signal?.aborted && seq === albumLoadSeqRef.current) setAlbums(loaded);
      })
      .catch((error: unknown) => {
        if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
          return;
        }
        if (seq === albumLoadSeqRef.current) {
          setMessage(
            error instanceof Error ? error.message : t('admin.albums.loadFailed'),
          );
        }
      })
      .finally(() => {
        if (!signal?.aborted && seq === albumLoadSeqRef.current) {
          hasLoadedRef.current = true;
          setLoading(false);
          setRefreshing(false);
        }
      });
  };
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
    // 仅随搜索与状态筛选拉取相册列表（含点击搜索按钮触发的修订号）
  }, [debouncedQuery, queryRevision, statusFilter]);
  useEffect(() => {
    if (location.hash !== '#admin-album-create-form') return;
    const form = document.getElementById('admin-album-create-form');
    if (form) form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [location.hash]);
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    const payload = {
      title,
      description: '',
      visibility: 'public',
      allowComments: true,
      allowDownload: false,
    };
    try {
      await adminApiGateway.postIdempotent(
        adminApiGateway.paths.albums,
        payload,
        createIdem.getKey(payload),
      );
      createIdem.reset();
      adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
      setTitle('');
      showToast(t('admin.albums.created'));
      load();
    } catch (error) {
      const msg = error instanceof Error ? error.message : t('admin.albums.createFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setCreating(false);
    }
  }
  function publish(id: string) {
    return runAlbumAction(id, async () => {
      try {
        const result = await adminApiGateway.postEnvelope<ArrivalPublishResponse>(
          adminApiGateway.paths.albumAction(id, 'publish'),
          {
            notifyMode: notifySubscribers ? 'auto' : 'silent',
          },
        );
        adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
        showToast(
          buildArrivalPublishMessage(
            'album',
            t('admin.albums.published'),
            result,
            t,
          ),
        );
        load();
      } catch (error) {
        const msg = error instanceof Error ? error.message : t('admin.albums.publishFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }
  function archive(id: string) {
    return runAlbumAction(id, async () => {
      if (!(await confirm({ description: t('admin.albums.confirmArchive') })))
        return;
      try {
        await adminApiGateway.post(adminApiGateway.paths.albumAction(id, 'archive'));
        adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
        showToast(t('admin.albums.archived'));
        load();
      } catch (error) {
        const msg = error instanceof Error ? error.message : t('admin.albums.archiveFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }
  function revertToDraft(id: string) {
    return runAlbumAction(id, async () => {
      try {
        await adminApiGateway.post(adminApiGateway.paths.albumAction(id, 'draft'));
        adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
        showToast(t('admin.albums.revertedToDraft'));
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.albums.revertToDraftFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }
  function remove(id: string) {
    return runAlbumAction(id, async () => {
      if (!(await confirm({ description: t('admin.albums.confirmDelete') })))
        return;
      try {
        await adminApiGateway.delete(adminApiGateway.paths.album(id));
        adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
        showToast(t('admin.albums.deleted'));
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.albums.deleteFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }
  return (
    <section className="@container flex flex-col gap-2.5 sm:gap-3.5">
      <FilterCard
        activeFilterCount={statusFilter ? 1 : 0}
        searchSlot={
          <SearchInput
            ariaLabel={t('admin.albums.searchLabel')}
            placeholder={t('admin.albums.searchPlaceholder')}
            value={query}
            onChange={setQuery}
            onSearch={flushQuery}
          />
        }
      >
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('admin.albums.statusLabel')}
            <Select
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
            >
              <option value="">{t('admin.common.all')}</option>
              <option value="draft">{enumLabel('publishStatus', 'draft')}</option>
              <option value="published">{enumLabel('publishStatus', 'published')}</option>
              <option value="archived">{enumLabel('publishStatus', 'archived')}</option>
            </Select>
          </label>
        </div>
      </FilterCard>
      <div className="flex items-center justify-end px-1">
        <label className="flex w-fit items-center gap-1.5 text-xs text-muted-foreground">
          <input
            checked={notifySubscribers}
            type="checkbox"
            onChange={(event) => setNotifySubscribers(event.currentTarget.checked)}
          />
          {t('admin.albums.notifySubscribers')}
        </label>
      </div>
      <Card className="p-2.5 sm:p-3" id="admin-album-create-form">
        <form className="flex flex-row items-end gap-2" onSubmit={create}>
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('admin.albums.createTitleLabel')}
            <Input
              maxLength={200}
              placeholder={t('admin.albums.createTitlePlaceholder')}
              required
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <Button className="shrink-0" disabled={creating} type="submit">
            <Plus className="size-3.5" />
            {t('admin.albums.createBtn')}
          </Button>
        </form>
      </Card>
      {message ? (
        <p className="rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
          {message}
        </p>
      ) : null}
      {loading ? (
        <MobileInlineLoading
          label={t('admin.albums.loading')}
          variant="list"
        />
      ) : null}
      {!loading ? (
        <ul
          aria-busy={refreshing}
          className={`m-0 flex list-none flex-col divide-y divide-border border-y border-border bg-card p-0 transition-opacity sm:border ${
            refreshing ? 'opacity-70' : ''
          }`}
        >
          {pagedAlbums.map((album) => (
            <li
              className="flex flex-col gap-1.5 p-2 sm:gap-2 sm:p-3"
              key={album.id}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <Link
                    className="block truncate text-sm font-semibold text-foreground no-underline"
                    to={appPaths.adminAlbumEdit(album.id)}
                  >
                    {album.title}
                  </Link>
                  <a
                    className="mt-1 inline-block rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground no-underline"
                    href={appPaths.album(album.slug)}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {appPaths.album(album.slug)}
                  </a>
                </div>
                <Badge
                  variant={
                    album.status === 'published'
                      ? 'brand'
                      : album.status === 'draft'
                        ? 'secondary'
                        : 'outline'
                  }
                >
                  {enumLabel('publishStatus', album.status)}
                </Badge>
              </div>
              <AdminReactionBadges counts={album.reactionCounts} />
              <div
                aria-label={t('admin.albums.actionsFor', { title: album.title })}
                className="flex flex-wrap gap-1.5 border-t border-border/60 pt-2"
                role="group"
              >
                {album.visibility === 'private' ? (
                  <Button
                    disabled={album.status !== 'published'}
                    size="sm"
                    title={album.status !== 'published' ? t('admin.albums.shareRequiresPublished') : undefined}
                    type="button"
                    variant="outline"
                    onClick={() =>
                      setPrivateShareTarget({
                        id: album.id,
                        title: album.title,
                        slug: album.slug,
                        coverUrl: album.coverMediaId
                          ? adminApiGateway.paths.mediaPreview(album.coverMediaId, 'medium')
                          : null,
                      })
                    }
                  >
                    <Lock className="size-3.5" />
                    {t('admin.albums.privateShareBtn')}
                  </Button>
                ) : (
                  <Button
                    disabled={album.status !== 'published'}
                    size="sm"
                    title={album.status !== 'published' ? t('admin.albums.shareRequiresPublished') : undefined}
                    type="button"
                    variant="outline"
                    onClick={() =>
                      setShareTarget({
                        title: album.title,
                        targetType: 'album',
                        targetKey: album.slug,
                        coverUrl: album.coverMediaId
                          ? adminApiGateway.paths.mediaPreview(album.coverMediaId, 'medium')
                          : null,
                      })
                    }
                  >
                    <Share2 className="size-3.5" />
                    {t('common.share')}
                  </Button>
                )}
                {album.status === 'draft' ? (
                  <Button
                    disabled={pendingAlbumId === album.id}
                    size="sm"
                    type="button"
                    onClick={() => void publish(album.id)}
                  >
                    {t('admin.albums.publishBtn')}
                  </Button>
                ) : null}
                {album.status === 'published' ? (
                  <Button
                    disabled={pendingAlbumId === album.id}
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => void archive(album.id)}
                  >
                    <Archive className="size-3.5" />
                    {t('admin.albums.archiveBtn')}
                  </Button>
                ) : null}
                {album.status === 'archived' ? (
                  <Button
                    disabled={pendingAlbumId === album.id}
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => void revertToDraft(album.id)}
                  >
                    <RotateCcw className="size-3.5" />
                    {t('admin.albums.toDraftBtn')}
                  </Button>
                ) : null}
                <Button
                  disabled={pendingAlbumId === album.id}
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => void remove(album.id)}
                >
                  <Trash2 className="size-3.5" />
                  {t('admin.common.delete')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {!loading ? (
        <PaginationBar {...albumPaginationProps} />
      ) : null}
      <AdminShareDialog
        target={shareTarget}
        onClose={() => setShareTarget(null)}
      />
      <AdminPrivateShareDialog
        target={privateShareTarget}
        onClose={() => setPrivateShareTarget(null)}
        onOpenPosterShare={(nextTarget) => setShareTarget(nextTarget)}
      />
    </section>
  );
}
export default AdminAlbumsPage;
