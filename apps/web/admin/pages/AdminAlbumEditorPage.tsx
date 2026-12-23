import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useParams } from "react-router-dom";
import { Archive, RotateCcw } from "lucide-react";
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
import { ImageLightbox } from "@/components/ui/image-lightbox.js";
import { Input, Textarea } from "@/components/ui/input.js";
import { SearchInput } from "@/components/search-input.js";
import { Select } from "@/components/ui/select.js";
import { showToast } from "@/components/ui/toast.js";
import { useConfirm } from "@/components/ui/confirm-dialog.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { enumLabel, useI18n } from "@/design-system.js";
import { useDebouncedValue } from "@/state/useDebouncedValue.js";
import { buildArrivalPublishMessage, type AdminProduct, type AdminMedia, type AdminAlbumDetail, type ArrivalPublishResponse } from "./shared.js";

export function AdminAlbumEditorPage() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const coverSelectId = useId();
  const { id = '' } = useParams();
  const [album, setAlbum] = useState<AdminAlbumDetail | null>(null);
  const [media, setMedia] = useState<AdminMedia[]>([]);
  const [knownMedia, setKnownMedia] = useState<Record<string, AdminMedia>>({});
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [knownProducts, setKnownProducts] = useState<Record<string, AdminProduct>>({});
  const [productQuery, setProductQuery] = useState('');
  const [debouncedProductQuery, flushProductQuery, productQueryRevision] = useDebouncedValue(productQuery, 600);
  const didInitProductSearchRef = useRef(false);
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
  const [selectedItems, setSelectedItems] = useState<
    Array<{ itemType: 'media' | 'product'; id: string }>
  >([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState('private');
  const [allowComments, setAllowComments] = useState(true);
  const [coverMediaId, setCoverMediaId] = useState('');
  const [allowDownload, setAllowDownload] = useState(false);
  const [notifySubscribers, setNotifySubscribers] = useState(true);
  const [expiresAt, setExpiresAt] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [coverLightboxOpen, setCoverLightboxOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  // 弹窗选择：草稿 id 列表仅在点击「确认」后才写回 selectedItems，取消不改写原已选
  const [pickerType, setPickerType] = useState<'media' | 'product' | null>(null);
  const [draftIds, setDraftIds] = useState<string[]>([]);
  const selectedMediaCount = selectedItems.filter((item) => item.itemType === 'media').length;
  const selectedProductCount = selectedItems.filter((item) => item.itemType === 'product').length;
  const savedSnapshotRef = useRef<string>('');

  function buildAlbumSnapshot(overrides?: {
    title?: string;
    description?: string;
    visibility?: string;
    allowComments?: boolean;
    coverMediaId?: string;
    allowDownload?: boolean;
    expiresAt?: string;
    selectedItems?: Array<{ itemType: 'media' | 'product'; id: string }>;
  }) {
    return JSON.stringify({
      title: overrides?.title ?? title,
      description: overrides?.description ?? description,
      visibility: overrides?.visibility ?? visibility,
      allowComments: overrides?.allowComments ?? allowComments,
      coverMediaId: overrides?.coverMediaId ?? coverMediaId,
      allowDownload: overrides?.allowDownload ?? allowDownload,
      expiresAt: overrides?.expiresAt ?? expiresAt,
      selectedItems: overrides?.selectedItems ?? selectedItems,
    });
  }

  useEffect(() => {
    let active = true;
    void Promise.all([
      adminApiGateway.get<AdminAlbumDetail>(adminApiGateway.paths.album(id)),
      adminApiGateway.getMediaList<AdminMedia[]>(
        new URLSearchParams({ publicationStatus: 'published' }),
      ),
      adminApiGateway.get<{ items: AdminProduct[] }>(
        adminApiGateway.withQuery(adminApiGateway.paths.productsSearch, {
          status: 'published',
          sort: 'createdAt',
          direction: 'desc',
          pageSize: 50,
        }),
      ),
    ])
      .then(
        ([
          loadedAlbum,
          loadedMedia,
          loadedProducts,
        ]) => {
          if (!active) return;
          setAlbum(loadedAlbum);
          const readyMedia = loadedMedia
            .filter(
              (item) =>
                item.processingStatus === 'ready' &&
                (item.publicationStatus === undefined ||
                  item.publicationStatus === 'published'),
            )
            .reverse();
          setMedia(readyMedia);
          const albumSeedMedia: Record<string, AdminMedia> = {};
          if (loadedAlbum.coverMediaId && loadedAlbum.coverMediaName) {
            albumSeedMedia[loadedAlbum.coverMediaId] = {
              id: loadedAlbum.coverMediaId,
              originalName: loadedAlbum.coverMediaName,
              processingStatus: 'ready',
            };
          }
          for (const item of loadedAlbum.items) {
            if (item.itemType === 'media' && item.mediaId && item.mediaName) {
              albumSeedMedia[item.mediaId] = {
                id: item.mediaId,
                originalName: item.mediaName,
                processingStatus: 'ready',
                kind: item.mediaKind,
                publicationStatus: item.mediaPublicationStatus,
              };
            }
          }
          setKnownMedia({
            ...albumSeedMedia,
            ...Object.fromEntries(readyMedia.map((item) => [item.id, item])),
          });
          const publishedProducts = loadedProducts.items.filter(
            (item) => item.status === 'published',
          );
          const albumSeedProducts: Record<string, AdminProduct> = {};
          for (const item of loadedAlbum.items) {
            if (item.itemType === 'product' && item.productId && item.productName) {
              albumSeedProducts[item.productId] = {
                id: item.productId,
                name: item.productName,
                slug: '',
                status: item.productStatus ?? 'published',
                priceAmount: null,
                currency: 'USD',
              };
            }
          }
          setProducts(publishedProducts);
          setKnownProducts({
            ...albumSeedProducts,
            ...Object.fromEntries(
              publishedProducts.map((item) => [item.id, item]),
            ),
          });
          setTitle(loadedAlbum.title);
          setDescription(loadedAlbum.description);
          setVisibility(loadedAlbum.visibility);
          setAllowComments(loadedAlbum.allowComments);
          const nextExpiresAt = loadedAlbum.expiresAt
            ? (() => {
                const expiry = new Date(loadedAlbum.expiresAt);
                expiry.setMinutes(expiry.getMinutes() - expiry.getTimezoneOffset());
                return expiry.toISOString().slice(0, 16);
              })()
            : '';
          const nextSelectedItems = loadedAlbum.items
            .sort((left, right) => left.sortOrder - right.sortOrder)
            .map((item) => ({
              itemType: item.itemType,
              id: item.itemType === 'media' ? item.mediaId : item.productId,
            }))
            .filter(
              (item): item is { itemType: 'media' | 'product'; id: string } =>
                Boolean(item.id),
            );
          setExpiresAt(nextExpiresAt);
          setCoverMediaId(loadedAlbum.coverMediaId ?? '');
          setAllowDownload(loadedAlbum.allowDownload);
          setSelectedItems(nextSelectedItems);
          savedSnapshotRef.current = buildAlbumSnapshot({
            title: loadedAlbum.title,
            description: loadedAlbum.description,
            visibility: loadedAlbum.visibility,
            allowComments: loadedAlbum.allowComments,
            coverMediaId: loadedAlbum.coverMediaId ?? '',
            allowDownload: loadedAlbum.allowDownload,
            expiresAt: nextExpiresAt,
            selectedItems: nextSelectedItems,
          });
        },
      )
      .catch((error) => {
        if (!active) return;
        setMessage(
          error instanceof Error
            ? error.message
            : t('admin.albumEditor.loadFailed'),
        );
      });
    return () => {
      active = false;
    };
  }, [id, t]);

  useEffect(() => {
    // 跳过首屏挂载时重复拉取，避免与 Promise.all 初始请求并发
    if (!didInitProductSearchRef.current) {
      didInitProductSearchRef.current = true;
      return;
    }
    const trimmed = debouncedProductQuery.trim();
    const controller = new AbortController();
    void adminApiGateway.get<{ items: AdminProduct[] }>(
      adminApiGateway.withQuery(adminApiGateway.paths.productsSearch, {
        q: trimmed || undefined,
        status: 'published',
        sort: 'createdAt',
        direction: 'desc',
        pageSize: 50,
      }),
      { signal: controller.signal },
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        const publishedProducts = result.items.filter(
          (item) => item.status === 'published',
        );
        setProducts(publishedProducts);
        setKnownProducts((current) => ({
          ...current,
          ...Object.fromEntries(
            publishedProducts.map((item) => [item.id, item]),
          ),
        }));
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
    };
  }, [debouncedProductQuery, productQueryRevision]);

  useEffect(() => {
    // 跳过首屏挂载时重复拉取，避免与 Promise.all 初始请求并发
    if (!didInitMediaSearchRef.current) {
      didInitMediaSearchRef.current = true;
      return;
    }
    const trimmed = debouncedMediaQuery.trim();
    const controller = new AbortController();
    const params = new URLSearchParams({ publicationStatus: 'published' });
    if (trimmed) params.set('q', trimmed);
    void adminApiGateway
      .getMediaList<AdminMedia[]>(params, { signal: controller.signal })
      .then((loadedMedia) => {
        if (controller.signal.aborted) return;
        const readyMedia = loadedMedia
          .filter(
            (item) =>
              item.processingStatus === 'ready' &&
              (item.publicationStatus === undefined ||
                item.publicationStatus === 'published'),
          )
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

  function openPicker(type: 'media' | 'product') {
    setDraftIds(
      selectedItems.filter((item) => item.itemType === type).map((item) => item.id),
    );
    setPickerType(type);
  }

  function toggleDraft(itemId: string) {
    setDraftIds((current) =>
      current.includes(itemId)
        ? current.filter((value) => value !== itemId)
        : [...current, itemId],
    );
  }

  function confirmPicker() {
    if (!pickerType) return;
    const type = pickerType;
    const draft = new Set(draftIds);
    setSelectedItems((current) => {
      const existing = new Set(
        current.filter((item) => item.itemType === type).map((item) => item.id),
      );
      const kept = current.filter(
        (item) => item.itemType !== type || draft.has(item.id),
      );
      const added = draftIds
        .filter((itemId) => !existing.has(itemId))
        .map((itemId) => ({ itemType: type, id: itemId }));
      return [...kept, ...added];
    });
    if (type === 'product') {
      setKnownProducts((current) => ({
        ...current,
        ...Object.fromEntries(
          products.filter((item) => draft.has(item.id)).map((item) => [item.id, item]),
        ),
      }));
    }
    setPickerType(null);
  }

  async function confirmPublicVisibilityTransition(): Promise<boolean> {
    if (album && album.visibility === 'private' && visibility === 'public') {
      return confirm({
        description: t('admin.albumEditor.confirmPublicRevokeShares'),
        variant: 'destructive',
      });
    }
    return true;
  }

  async function persistAlbumChanges() {
    const items = selectedItems.map((item, sortOrder) =>
      item.itemType === 'media'
        ? { itemType: 'media' as const, mediaId: item.id, sortOrder }
        : { itemType: 'product' as const, productId: item.id, sortOrder },
    );
    await adminApiGateway.patch(adminApiGateway.paths.album(id), {
      title,
      description,
      visibility,
      allowComments,
      coverMediaId: coverMediaId || null,
      allowDownload,
      expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
    });
    await adminApiGateway.put(adminApiGateway.paths.albumItems(id), items);
    setAlbum((current) =>
      current
        ? {
            ...current,
            title,
            description,
            visibility: visibility as AdminAlbumDetail['visibility'],
            allowComments,
            coverMediaId: coverMediaId || null,
            allowDownload,
            expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
          }
        : current,
    );
    adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
    savedSnapshotRef.current = buildAlbumSnapshot();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!(await confirmPublicVisibilityTransition())) return;
    try {
      await persistAlbumChanges();
      showToast(t('admin.albumEditor.saved'));
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : t('admin.albumEditor.saveFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    }
  }

  async function publish() {
    setMessage(null);
    try {
      // 仅当存在未保存修改时才先自动保存，已保存状态下直接发布以保持响应迅速。
      if (buildAlbumSnapshot() !== savedSnapshotRef.current) {
        if (!(await confirmPublicVisibilityTransition())) return;
        await persistAlbumChanges();
      }
      const result = await adminApiGateway.postEnvelope<ArrivalPublishResponse>(
        adminApiGateway.paths.albumAction(id, 'publish'),
        {
          notifyMode: notifySubscribers ? 'auto' : 'silent',
        },
      );
      adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
      setAlbum((current) =>
        current ? { ...current, status: 'published' } : current,
      );
      showToast(
        buildArrivalPublishMessage(
          'album',
          t('admin.albumEditor.published'),
          result,
          t,
        ),
      );
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('admin.albumEditor.publishFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    }
  }

  async function archive() {
    if (pendingAction !== null) return;
    if (!(await confirm({ description: t('admin.albums.confirmArchive') })))
      return;
    setPendingAction('archive');
    setMessage(null);
    try {
      await adminApiGateway.post(adminApiGateway.paths.albumAction(id, 'archive'));
      adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
      setAlbum((current) =>
        current ? { ...current, status: 'archived' } : current,
      );
      showToast(t('admin.albums.archived'));
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('admin.albums.archiveFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setPendingAction(null);
    }
  }

  async function revertToDraft() {
    if (pendingAction !== null) return;
    setPendingAction('draft');
    setMessage(null);
    try {
      await adminApiGateway.post(adminApiGateway.paths.albumAction(id, 'draft'));
      adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
      setAlbum((current) =>
        current ? { ...current, status: 'draft' } : current,
      );
      showToast(t('admin.albums.revertedToDraft'));
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('admin.albums.revertToDraftFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setPendingAction(null);
    }
  }

  if (!album)
    return (
      <section className="@container flex flex-col gap-3.5">
        {message ? (
          <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
            {message}
          </p>
        ) : null}
        {!message ? (
          <MobileInlineLoading
            label={t('admin.albumEditor.loading')}
            variant="form"
          />
        ) : null}
      </section>
    );
  const selectedCoverMedia = coverMediaId
    ? knownMedia[coverMediaId] ??
      media.find((item) => item.id === coverMediaId) ??
      null
    : null;
  const coverMediaOptions =
    selectedCoverMedia && !media.some((item) => item.id === selectedCoverMedia.id)
      ? [selectedCoverMedia, ...media]
      : media;

  return (
    <section className="@container flex flex-col gap-4">
      <Card className="p-3.5">
        <form className="flex flex-col gap-3.5" onSubmit={save}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
            <div className="flex min-w-0 items-center gap-2">
              <strong className="truncate text-sm font-semibold text-foreground">{album.title}</strong>
              <Badge className="shrink-0 whitespace-nowrap" variant={album.status === 'published' ? 'brand' : 'secondary'}>
                {enumLabel('publishStatus', album.status)}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" type="submit">{t('admin.albumEditor.saveBtn')}</Button>
              {album.status === 'draft' ? (
                <>
                  {visibility === 'public' ? (
                    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <input
                        checked={notifySubscribers}
                        type="checkbox"
                        onChange={(event) =>
                          setNotifySubscribers(event.currentTarget.checked)
                        }
                      />
                      {t('admin.albums.notifySubscribers')}
                    </label>
                  ) : null}
                  <Button
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => void publish()}
                  >
                    {t('admin.albumEditor.publishBtn')}
                  </Button>
                </>
              ) : null}
              {album.status === 'published' ? (
                <Button
                  disabled={pendingAction !== null}
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => void archive()}
                >
                  <Archive className="size-3.5" />
                  {t('admin.albums.archiveBtn')}
                </Button>
              ) : null}
              {album.status === 'archived' ? (
                <Button
                  disabled={pendingAction !== null}
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => void revertToDraft()}
                >
                  <RotateCcw className="size-3.5" />
                  {t('admin.albums.toDraftBtn')}
                </Button>
              ) : null}
            </div>
          </div>
          {message ? (
            <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
              {message}
            </p>
          ) : null}
          <div className="grid grid-cols-1 gap-2.5 @xl:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('admin.albumEditor.title')}
              <Input
                maxLength={200}
                required
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('admin.albumEditor.visibility')}
              <Select
                value={visibility}
                onChange={(event) => setVisibility(event.target.value)}
              >
                <option value="private">{t('admin.albumEditor.visPrivate')}</option>
                <option value="public">{t('admin.albumEditor.visPublic')}</option>
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('admin.albumEditor.expiresAt')}
              <Input
                type="datetime-local"
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </label>
            <div className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              <label htmlFor={coverSelectId}>{t('admin.albumEditor.coverImage')}</label>
              <Select
                id={coverSelectId}
                value={coverMediaId}
                onChange={(event) => setCoverMediaId(event.target.value)}
              >
                <option value="">{t('admin.albumEditor.noCover')}</option>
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
              ) : (
                <span className="text-[11px] text-muted-foreground">
                  {t('admin.albumEditor.coverAutoHint')}
                </span>
              )}
            </div>
          </div>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('admin.albumEditor.description')}
            <Textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <div className="grid grid-cols-2 gap-2 [&>*]:min-w-0">
            <label className="flex min-h-11 items-center gap-2 rounded-[var(--ac-panel-radius)] border border-border bg-muted/25 px-3 py-2 text-xs text-foreground">
              <input
                checked={allowComments}
                className="size-4 shrink-0 accent-primary"
                type="checkbox"
                onChange={(event) => setAllowComments(event.target.checked)}
              />
              <span className="truncate">{t('admin.albumEditor.allowComments')}</span>
            </label>
            <label className="flex min-h-11 items-center gap-2 rounded-[var(--ac-panel-radius)] border border-border bg-muted/25 px-3 py-2 text-xs text-foreground">
              <input
                checked={allowDownload}
                className="size-4 shrink-0 accent-primary"
                type="checkbox"
                onChange={(event) => setAllowDownload(event.target.checked)}
              />
              <span className="truncate">{t('admin.albumEditor.allowDownload')}</span>
            </label>
          </div>
          <fieldset className="m-0 flex min-w-0 max-w-full flex-col gap-2.5 overflow-hidden rounded-[var(--ac-panel-radius)] border border-border p-3">
            <legend className="px-1 text-xs font-semibold text-foreground">{t('admin.albumEditor.mediaOrder')}</legend>
            <div className="grid grid-cols-1 gap-2 @md:grid-cols-2">
              <Button
                data-testid="album-pick-media"
                size="sm"
                type="button"
                variant="outline"
                onClick={() => openPicker('media')}
              >
                {t('admin.albumEditor.pickImages', { count: selectedMediaCount })}
              </Button>
              <Button
                data-testid="album-pick-products"
                size="sm"
                type="button"
                variant="outline"
                onClick={() => openPicker('product')}
              >
                {t('admin.albumEditor.pickProducts', { count: selectedProductCount })}
              </Button>
            </div>
          </fieldset>
          {selectedItems.length > 0 ? (
            <fieldset className="m-0 flex min-w-0 max-w-full flex-col gap-2 overflow-hidden rounded-[var(--ac-panel-radius)] border border-border p-3">
              <legend className="px-1 text-xs font-semibold text-foreground">{t('admin.albumEditor.selectedOrder')}</legend>
              <ol className="m-0 flex list-none flex-col divide-y divide-border rounded-[var(--ac-panel-radius)] border border-border p-0">
                {selectedItems.map((item, index) => {
                  const linkedProduct =
                    item.itemType === 'product'
                      ? knownProducts[item.id] ??
                        products.find((candidate) => candidate.id === item.id)
                      : undefined;
                  const linkedMedia =
                    item.itemType === 'media'
                      ? knownMedia[item.id] ??
                        media.find((candidate) => candidate.id === item.id)
                      : undefined;
                  return (
                  <li className="flex min-w-0 items-center justify-between gap-2 px-3 py-2 text-xs text-foreground" key={`${item.itemType}-${item.id}`}>
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <span className="min-w-0 truncate">
                        {item.itemType === 'media'
                          ? t('admin.albumEditor.itemMedia')
                          : t('admin.albumEditor.itemProduct')}{' '}
                        —{' '}
                        {(item.itemType === 'media'
                          ? linkedMedia?.originalName
                          : linkedProduct?.name) ?? item.id}
                      </span>
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        disabled={index === 0}
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() =>
                          setSelectedItems((current) => {
                            if (index === 0) return current;
                            const previous = current[index - 1];
                            const selected = current[index];
                            if (!previous || !selected) return current;
                            const next = [...current];
                            next[index - 1] = selected;
                            next[index] = previous;
                            return next;
                          })
                        }
                      >
                        {t('admin.albumEditor.up')}
                      </Button>
                      <Button
                        disabled={index === selectedItems.length - 1}
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() =>
                          setSelectedItems((current) => {
                            if (index >= current.length - 1) return current;
                            const selected = current[index];
                            const following = current[index + 1];
                            if (!selected || !following) return current;
                            const next = [...current];
                            next[index] = following;
                            next[index + 1] = selected;
                            return next;
                          })
                        }
                      >
                        {t('admin.albumEditor.down')}
                      </Button>
                      <Button
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() =>
                          setSelectedItems((current) =>
                            current.filter((_, position) => position !== index),
                          )
                        }
                      >
                        {t('common.remove')}
                      </Button>
                    </div>
                  </li>
                  );
                })}
              </ol>
            </fieldset>
          ) : null}
          {selectedItems.length > 0 ? (
            <div className="h-0" />
          ) : null}
        </form>
      </Card>
      <Dialog
        open={pickerType !== null}
        onOpenChange={(open) => {
          if (!open) setPickerType(null);
        }}
      >
        <DialogContent
          className="w-[min(94vw,32rem)] shadow-[var(--ac-shadow-md)]"
          data-testid="album-picker-dialog"
        >
          <DialogHeader>
            <DialogTitle className="text-base">
              {pickerType === 'media'
                ? t('admin.albumEditor.pickImagesTitle')
                : t('admin.albumEditor.products')}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {t('admin.albumEditor.mediaOrder')}
            </DialogDescription>
          </DialogHeader>
            <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-4">
              {pickerType === 'media' ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      size="sm"
                      type="button"
                      variant="outline"
                      onClick={() =>
                        setDraftIds((current) => {
                          const currentSet = new Set(current);
                          const allSelected =
                            pagedMedia.length > 0 &&
                            pagedMedia.every((item) => currentSet.has(item.id));
                          return allSelected
                            ? current.filter(
                                (selectedId) => !pagedMedia.some((item) => item.id === selectedId),
                              )
                            : [
                                ...current,
                                ...pagedMedia
                                  .filter((item) => !currentSet.has(item.id))
                                  .map((item) => item.id),
                              ];
                        })
                      }
                    >
                      {pagedMedia.length > 0 &&
                      pagedMedia.every((item) => draftIds.includes(item.id))
                        ? t('admin.albumEditor.clearImageSel')
                        : t('admin.albumEditor.selectAllImages', { count: pagedMedia.length })}
                    </Button>
                    <SearchInput
                      ariaLabel={t('admin.albumEditor.mediaSearchPlaceholder')}
                      className="min-w-[10rem] max-w-xs flex-1"
                      placeholder={t('admin.albumEditor.mediaSearchPlaceholder')}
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
                  </div>
                  <div className="grid grid-cols-1 gap-2 @lg:grid-cols-2">
                    {pagedMedia.map((item) => (
                      <label className="flex min-h-11 min-w-0 max-w-full items-center gap-2.5 rounded-[var(--ac-panel-radius)] border border-border bg-muted/25 p-2 text-xs text-foreground" key={item.id}>
                        <input
                          checked={draftIds.includes(item.id)}
                          className="size-4 accent-primary"
                          type="checkbox"
                          onChange={() => toggleDraft(item.id)}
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
                </>
              ) : (
                <>
                  <SearchInput
                    ariaLabel={t('admin.albumEditor.productSearchPlaceholder')}
                    placeholder={t('admin.albumEditor.productSearchPlaceholder')}
                    value={productQuery}
                    onChange={setProductQuery}
                    onSearch={flushProductQuery}
                  />
                  <div className="flex flex-col gap-2">
                    {products.map((item) => (
                      <label className="flex min-h-11 min-w-0 max-w-full items-center gap-2.5 rounded-[var(--ac-panel-radius)] border border-border bg-muted/25 px-2.5 py-1.5 text-xs text-foreground" key={item.id}>
                        <input
                          checked={draftIds.includes(item.id)}
                          className="size-4 accent-primary"
                          type="checkbox"
                          onChange={() => toggleDraft(item.id)}
                        />
                        <span className="min-w-0 flex-1 truncate">{item.name}</span>
                      </label>
                    ))}
                  </div>
                </>
              )}
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-border/60 px-4 py-3">
              <Button size="sm" type="button" variant="outline" onClick={() => setPickerType(null)}>
                {t('common.cancel')}
              </Button>
              <Button data-testid="album-picker-confirm" size="sm" type="button" onClick={confirmPicker}>
                {t('common.confirm')}
              </Button>
            </div>
        </DialogContent>
      </Dialog>
      <ImageLightbox
        alt={selectedCoverMedia?.originalName ?? ''}
        closeLabel={t('common.close')}
        open={coverLightboxOpen && Boolean(selectedCoverMedia && selectedCoverMedia.kind !== 'video')}
        src={
          selectedCoverMedia && selectedCoverMedia.kind !== 'video'
            ? adminApiGateway.paths.mediaPreview(selectedCoverMedia.id, 'medium')
            : null
        }
        testId="admin-album-cover-lightbox"
        title={t('admin.albumEditor.coverImage')}
        onOpenChange={setCoverLightboxOpen}
      />
    </section>
  );
}
export default AdminAlbumEditorPage;
