import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';

import {
  adminApiGateway,
  computeFileSha256Hex,
  formatByteSize,
  resolveUploadLimitForFile,
  type MediaUploadResult,
  type UploadProgress,
} from '@/lib/admin-api-gateway.js';
import {
  copyShareText,
  downloadFiles,
  shareOrDownloadFiles,
  supportsFileSharing,
  type ShareableFile,
} from '@/lib/file-sharing.js';
import {
  useShareFilePreparation,
  type SharePreparationSource,
} from '@/components/use-share-file-preparation.js';
import { ChevronDown } from 'lucide-react';
import { MobileInlineEmpty } from '@/components/mobile-inline-empty.js';
import { MobileInlineLoading } from '@/components/mobile-inline-loading.js';
import { PaginationBar, useListPagination } from '@/components/pagination-bar.js';
import { enumLabel, useI18n } from '@/design-system.js';
import { Badge } from '@/components/ui/badge.js';
import { Button } from '@/components/ui/button.js';
import { Card } from '@/components/ui/card.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.js';
import { ImageLightbox } from '@/components/ui/image-lightbox.js';
import { Input, Textarea } from '@/components/ui/input.js';
import { Select } from '@/components/ui/select.js';
import { SelectWithAdd, TaxonomyChecklistWithAdd } from '@/components/select-with-add.js';
import { StorageRecycleBinCard } from './StorageRecycleBinCard.js';
import { showToast } from '@/components/ui/toast.js';
import { useConfirm } from '@/components/ui/confirm-dialog.js';

interface UploadItem {
  clientId: string;
  file: File;
  sha256?: string;
  state: 'queued' | 'uploading' | 'paused' | 'processing' | 'ready' | 'failed';
  progress: UploadProgress;
  result?: MediaUploadResult;
  error?: string;
}

const HASH_CONCURRENCY = 4;
const UPLOAD_POOL_CONCURRENCY = 3;

/** 有界并发调度器：不限制选入队列总数，以固定并发窗口平滑消化批量任务。 */
async function runConcurrentPool<T>(
  queue: readonly T[],
  concurrency: number,
  worker: (entry: T) => Promise<void>,
): Promise<void> {
  if (!queue.length) return;
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), queue.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < queue.length) {
        const nextIndex = cursor;
        cursor += 1;
        const item = queue[nextIndex];
        if (item !== undefined) {
          await worker(item);
        }
      }
    }),
  );
}

const ACCEPTED_MIME_BY_EXTENSION: Record<string, string> = {
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
};

function isAcceptedMediaFile(file: File): boolean {
  const lowerName = file.name.toLowerCase();
  const dotIndex = lowerName.lastIndexOf('.');
  if (dotIndex < 0) return false;
  const expectedMime = ACCEPTED_MIME_BY_EXTENSION[lowerName.slice(dotIndex)];
  if (!expectedMime) return false;
  return file.type.toLowerCase() === expectedMime && file.size > 0;
}

let uploadClientSeq = 0;
function nextUploadClientId(): string {
  uploadClientSeq += 1;
  return `upload-${Date.now()}-${uploadClientSeq}`;
}

interface MediaTag {
  id: string;
  name: string;
}

interface MediaFolder {
  id: string;
  name: string;
}

interface MediaRecord {
  id: string;
  originalName: string;
  kind: 'image' | 'video';
  processingStatus: string;
  processingError: string | null;
  copyText: string | null;
  mimeType: string;
  folderId: string | null;
  publicationStatus: 'draft' | 'published' | 'archived';
  sortOrder: number;
  tags: MediaTag[];
}

interface SimilarMediaResult {
  media: MediaRecord;
  similarity: number;
  reason: 'perceptual_hash' | 'filename';
  products: Array<{ id: string; name: string; slug: string }>;
}

const emptyProgress: UploadProgress = { loaded: 0, total: 0, percent: 0 };
const UPLOAD_QUEUE_PAGE_SIZE = 10;
const SIMILAR_RESULTS_PAGE_SIZE = 10;
const VIDEO_POLL_DELAYS_MS = [3_000, 4_000, 5_000, 8_000, 10_000, 15_000];
const MAX_VIDEO_POLL_ATTEMPTS = 40;

export function AdminMediaPage() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [items, setItems] = useState<UploadItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [pendingActionKey, setPendingActionKey] = useState<string | null>(null);
  const [library, setLibrary] = useState<MediaRecord[]>([]);
  const [folders, setFolders] = useState<MediaFolder[]>([]);
  const [tags, setTags] = useState<MediaTag[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [folderFilter, setFolderFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sort, setSort] = useState<'manual' | 'name' | 'newest'>('manual');
  const [copyText, setCopyText] = useState('');
  const [watermarkText, setWatermarkText] = useState('');
  const [editFolderId, setEditFolderId] = useState('');
  const [editStatus, setEditStatus] = useState<'draft' | 'published' | 'archived'>('draft');
  const [editTagIds, setEditTagIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<MediaRecord | null>(null);
  const {
    pagedItems: pagedUploadItems,
    paginationProps: uploadPaginationProps,
  } = useListPagination(items, UPLOAD_QUEUE_PAGE_SIZE);
  const {
    page: mediaPage,
    pageSize: mediaPageSize,
    pagedItems: pagedLibrary,
    paginationProps: libraryPaginationProps,
  } = useListPagination(library, 20);
  const [similarResults, setSimilarResults] = useState<SimilarMediaResult[]>(
    [],
  );
  const {
    pagedItems: pagedSimilarResults,
    paginationProps: similarPaginationProps,
  } = useListPagination(similarResults, SIMILAR_RESULTS_PAGE_SIZE);
  const [message, setMessage] = useState<string | null>(null);
  const [uploadLimits, setUploadLimits] = useState<
    Awaited<ReturnType<typeof adminApiGateway.getEffectiveUploadLimits>>
  >(null);
  const [selecting, setSelecting] = useState(false);
  const uploadControls = useRef(
    new Map<string, { paused: boolean; resume?: () => void }>(),
  );
  const tRef = useRef(t);
  tRef.current = t;
  const loadLibraryRef = useRef<(options?: { silent?: boolean }) => Promise<void>>(
    async () => undefined,
  );

  const totalProgress = useMemo(() => {
    if (!items.length) return 0;
    return Math.round(
      items.reduce((sum, item) => sum + item.progress.percent, 0) /
        items.length,
    );
  }, [items]);

  async function loadLibrary(options?: { silent?: boolean }) {
    if (!options?.silent) setLoading(true);
    try {
      const query = new URLSearchParams({ sort });
      if (folderFilter) query.set('folderId', folderFilter);
      if (statusFilter) query.set('publicationStatus', statusFilter);
      const [media, folderList, tagList] = await Promise.all([
        adminApiGateway.getMediaList<MediaRecord[]>(query),
        adminApiGateway.getMediaFolders<MediaFolder[]>(),
        adminApiGateway.getMediaTags<MediaTag[]>(),
      ]);
      setLibrary(media);
      setFolders(folderList);
      setTags(tagList);
      setSelectedIds((current) =>
        current.filter((id) => media.some((record) => record.id === id)),
      );
    } finally {
      if (!options?.silent) setLoading(false);
    }
  }
  loadLibraryRef.current = loadLibrary;

  useEffect(() => {
    void loadLibrary().catch((error) =>
      setMessage(
        error instanceof Error
          ? error.message
          : t('media.loadFailed'),
      ),
    );
  }, [folderFilter, sort, statusFilter, t]);

  useEffect(() => {
    const controller = new AbortController();
    void adminApiGateway
      .getEffectiveUploadLimits({ signal: controller.signal })
      .then((limits) => {
        if (!controller.signal.aborted && limits) {
          setUploadLimits(limits);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const selectedShareSources = useMemo<SharePreparationSource[]>(() => {
    const selected = library.filter((record) => selectedIds.includes(record.id));
    if (selected.some((record) => record.kind !== 'image' || record.processingStatus !== 'ready')) {
      return [];
    }
    return selected.map((record) => ({
      id: record.id,
      originalName: record.originalName,
      mimeType: record.mimeType,
      fetchUrl: adminApiGateway.paths.mediaPreview(record.id, 'original'),
    }));
  }, [library, selectedIds]);

  const {
    preparedShareFiles,
    preparingShareIds,
    clearPreparedItem,
    resetPrepared,
  } = useShareFilePreparation({
    selectedItems: selectedShareSources,
    maxFiles: 30,
    loadBlob: (item) => adminApiGateway.download(item.fetchUrl),
    fallbackErrorMessage: t('media.sharePrepFailed'),
    onError: setMessage,
  });

  function update(clientId: string, changes: Partial<UploadItem>) {
    setItems((current) =>
      current.map((item) =>
        item.clientId === clientId ? { ...item, ...changes } : item,
      ),
    );
  }

  const pendingVideoIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of items) {
      if (item.state === 'processing' && item.result?.id) {
        ids.add(item.result.id);
      }
    }
    for (const record of library) {
      if (record.kind === 'video' && record.processingStatus === 'pending') {
        ids.add(record.id);
      }
    }
    return Array.from(ids).sort().slice(0, 50);
  }, [items, library]);
  const pendingVideoIdsKey = pendingVideoIds.join(',');

  // 所有处理中视频共用单条退避轮询通道，避免并发请求 media?sort=newest 拉高 QPS
  useEffect(() => {
    if (!pendingVideoIdsKey) return undefined;
    const targetIds = pendingVideoIdsKey.split(',');
    let cancelled = false;
    let attempt = 0;
    let timerId: number | undefined;
    const activeController = new AbortController();

    const clearTimer = () => {
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        timerId = undefined;
      }
    };

    const scheduleNext = () => {
      if (cancelled || attempt >= MAX_VIDEO_POLL_ATTEMPTS) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      const delay =
        VIDEO_POLL_DELAYS_MS[
          Math.min(attempt, VIDEO_POLL_DELAYS_MS.length - 1)
        ] ?? 15_000;
      clearTimer();
      timerId = window.setTimeout(() => {
        void pollOnce();
      }, delay);
    };

    const pollOnce = async () => {
      if (cancelled || attempt >= MAX_VIDEO_POLL_ATTEMPTS) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      attempt += 1;
      try {
        const records = await adminApiGateway.get<MediaRecord[]>(
          adminApiGateway.withQuery(adminApiGateway.paths.media, {
            ids: targetIds.join(','),
          }),
          { signal: activeController.signal },
        );
        if (cancelled) return;
        const byId = new Map(records.map((record) => [record.id, record]));
        const settled = new Map<string, MediaRecord>();
        for (const record of records) {
          if (
            record.processingStatus === 'ready' ||
            record.processingStatus === 'failed'
          ) {
            settled.set(record.id, record);
          }
        }
        if (settled.size > 0) {
          setItems((current) =>
            current.map((entry) => {
              const id = entry.result?.id;
              if (!id) return entry;
              const resolved = settled.get(id);
              if (!resolved) return entry;
              if (resolved.processingStatus === 'ready') {
                return {
                  ...entry,
                  state: 'ready',
                  error: undefined,
                  result: {
                    id: resolved.id,
                    originalName: resolved.originalName,
                    kind: 'video',
                    processingStatus: 'ready',
                    processingError: null,
                  },
                };
              }
              return {
                ...entry,
                state: 'failed',
                error: resolved.processingError ?? tRef.current('media.videoFailed'),
                result: {
                  id: resolved.id,
                  originalName: resolved.originalName,
                  kind: 'video',
                  processingStatus: 'failed',
                  processingError: resolved.processingError,
                },
              };
            }),
          );
          adminApiGateway.invalidateCache(adminApiGateway.paths.media);
          await loadLibraryRef.current({ silent: true });
        }
        const stillPending = targetIds.some((id) => {
          const found = byId.get(id);
          return !found || found.processingStatus === 'pending';
        });
        if (!stillPending) return;
      } catch {
        if (cancelled || activeController.signal.aborted) return;
      }
      scheduleNext();
    };

    const handleVisibilityChange = () => {
      if (cancelled) return;
      if (document.visibilityState === 'hidden') {
        clearTimer();
      } else if (timerId === undefined && attempt < MAX_VIDEO_POLL_ATTEMPTS) {
        scheduleNext();
      }
    };

    scheduleNext();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    return () => {
      cancelled = true;
      clearTimer();
      activeController.abort();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [pendingVideoIdsKey]);

  async function upload(
    clientId: string,
    selectedItem?: UploadItem,
    uploadOptions?: { refreshLibrary?: boolean },
  ): Promise<MediaUploadResult | undefined> {
    const item =
      selectedItem ?? items.find((entry) => entry.clientId === clientId);
    const file = item?.file;
    if (!file) return undefined;
    update(clientId, {
      state: 'uploading',
      error: undefined,
      progress: emptyProgress,
    });
    try {
      // 发送上传请求前再次确认站点生效大小上限，防止缓存过期或重试绕过前端校验
      const activeLimits =
        uploadLimits ??
        (await adminApiGateway.getEffectiveUploadLimits().catch(() => null));
      if (activeLimits) {
        const effectiveLimit = resolveUploadLimitForFile(file, activeLimits);
        if (file.size > effectiveLimit) {
          const tooLargeMessage = t('media.fileTooLarge', {
            name: file.name,
            limit: formatByteSize(effectiveLimit),
          });
          setMessage(tooLargeMessage);
          showToast(tooLargeMessage, { variant: 'error' });
          update(clientId, { state: 'failed', error: tooLargeMessage });
          return undefined;
        }
      }
      if (
        item?.result?.kind === 'video' &&
        (item.result.processingStatus === 'failed' ||
          item.result.processingStatus === 'pending')
      ) {
        const result = await adminApiGateway.post<MediaUploadResult>(
          adminApiGateway.paths.mediaRetryProcessing(item.result.id),
          {},
        );
        adminApiGateway.invalidateCache(adminApiGateway.paths.media);
        update(clientId, { state: 'processing', result, error: undefined });
        return result;
      }
      let result: MediaUploadResult | undefined;
      if (file.type === 'video/mp4') {
        const control = { paused: false } as {
          paused: boolean;
          resume?: () => void;
        };
        uploadControls.current.set(clientId, control);
        result = await adminApiGateway.uploadVideoMediaFile(
          file,
          (progress) => update(clientId, { progress }),
          () =>
            control.paused
              ? new Promise<void>((resolve) => {
                  control.resume = resolve;
                })
              : Promise.resolve(),
          item.sha256,
        );
        uploadControls.current.delete(clientId);
      } else {
        [result] = await adminApiGateway.uploadMediaFile(file, (progress) =>
          update(clientId, { progress }),
        );
      }
      if (!result) {
        throw new Error(t('media.uploadNoRecord'));
      }
      update(clientId, {
        state:
          result.processingStatus === 'failed'
            ? 'failed'
            : result.processingStatus === 'pending'
              ? 'processing'
              : 'ready',
        result,
        progress: { loaded: file.size, total: file.size, percent: 100 },
        error: result.processingError ?? undefined,
      });
      if (uploadOptions?.refreshLibrary !== false) {
        await loadLibrary({ silent: true });
      }
      return result;
    } catch (error) {
      uploadControls.current.delete(clientId);
      const errorMessage =
        error instanceof Error ? error.message : t('media.uploadFailed');
      // 若服务端校验判定文件类型或头信息非法，不将其留在上传列表
      if (
        errorMessage.includes('Only JPEG, PNG, WebP and MP4') ||
        errorMessage.includes('does not match the declared file extension') ||
        errorMessage.includes('file type is not allowed')
      ) {
        setItems((current) => current.filter((item) => item.clientId !== clientId));
        setMessage(errorMessage);
        showToast(errorMessage, { variant: 'error' });
        return undefined;
      }
      update(clientId, {
        state: 'failed',
        error: errorMessage,
      });
      return undefined;
    }
  }

  async function retryLibraryMedia(mediaId: string) {
    const key = `retry-${mediaId}`;
    if (pendingActionKey === key) return;
    setPendingActionKey(key);
    try {
      const updated = await adminApiGateway.post<MediaUploadResult>(
        adminApiGateway.paths.mediaRetryProcessing(mediaId),
        {},
      );
      adminApiGateway.invalidateCache(adminApiGateway.paths.media);
      setLibrary((current) =>
        current.map((record) =>
          record.id === mediaId
            ? {
                ...record,
                processingStatus: updated.processingStatus,
                processingError: updated.processingError,
              }
            : record,
        ),
      );
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : t('media.videoFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setPendingActionKey(null);
    }
  }

  async function handleFiles(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (!selected.length) return;
    setSelecting(true);
    // 选文件时若站点限制尚未预加载完成，先同步获取生效上限再放行队列；不截断选入文件总数
    const activeLimits =
      uploadLimits ??
      (await adminApiGateway.getEffectiveUploadLimits().catch(() => null));
    if (activeLimits && !uploadLimits) {
      setUploadLimits(activeLimits);
    }
    let invalidCount = 0;
    const oversizedNames: string[] = [];
    const acceptedFiles: File[] = [];
    for (const file of selected) {
      if (!isAcceptedMediaFile(file)) {
        invalidCount += 1;
        continue;
      }
      if (activeLimits) {
        const limit = resolveUploadLimitForFile(file, activeLimits);
        if (file.size > limit) {
          oversizedNames.push(
            t('media.fileTooLarge', {
              name: file.name,
              limit: formatByteSize(limit),
            }),
          );
          continue;
        }
      }
      acceptedFiles.push(file);
    }

    // 先计算合法且未超限文件的 SHA-256，用于客户端同批去重与后端秒传预检
    const hashed = new Array<{ file: File; sha256: string }>(acceptedFiles.length);
    await runConcurrentPool(
      acceptedFiles.map((file, index) => ({ file, index })),
      HASH_CONCURRENCY,
      async ({ file, index }) => {
        const sha256 = await computeFileSha256Hex(file);
        hashed[index] = { file, sha256 };
      },
    );

    const validHashed = hashed.filter(Boolean);
    const preflightMap = new Map<string, Awaited<ReturnType<typeof adminApiGateway.preflightMediaUploads>>[number]>();
    if (validHashed.length > 0) {
      const preflightResults = await adminApiGateway
        .preflightMediaUploads(
          validHashed.map(({ file, sha256 }) => ({
            sha256,
            byteSize: file.size,
            originalName: file.name,
            mimeType: file.type,
          })),
        )
        .catch(() => []);
      for (const res of preflightResults) {
        preflightMap.set(res.sha256, res);
      }
    }

    const newEntries: UploadItem[] = [];
    const primaryUploadEntries: UploadItem[] = [];
    const followersByDigest = new Map<string, UploadItem[]>();
    const leaderResolvers = new Map<
      string,
      { promise: Promise<MediaUploadResult | undefined>; resolve: (result?: MediaUploadResult) => void }
    >();
    const activeQueuedDigests = new Set(
      items
        .filter((entry) => entry.sha256 && entry.state !== 'failed')
        .map((entry) => entry.sha256!),
    );
    let instantDedupCount = 0;

    for (const { file, sha256 } of validHashed) {
      const preflight = preflightMap.get(sha256);
      if (preflight?.status === 'rejected') {
        if (preflight.reason === 'FILE_TOO_LARGE' && preflight.limit) {
          oversizedNames.push(
            t('media.fileTooLarge', {
              name: file.name,
              limit: formatByteSize(preflight.limit),
            }),
          );
        } else {
          invalidCount += 1;
        }
        continue;
      }
      if (preflight?.status === 'instant' && preflight.media) {
        instantDedupCount += 1;
        newEntries.push({
          clientId: nextUploadClientId(),
          file,
          sha256,
          state: 'ready',
          result: preflight.media,
          progress: { loaded: file.size, total: file.size, percent: 100 },
        });
        continue;
      }
      if (preflight?.status === 'processing' && preflight.media) {
        instantDedupCount += 1;
        newEntries.push({
          clientId: nextUploadClientId(),
          file,
          sha256,
          state: 'processing',
          result: preflight.media,
          progress: { loaded: file.size, total: file.size, percent: 100 },
        });
        continue;
      }
      // 同批次或队列内发现同指纹文件：仅主任务实际传字节，其余副本自动复用结果
      if (activeQueuedDigests.has(sha256) || followersByDigest.has(sha256)) {
        instantDedupCount += 1;
        const followerEntry: UploadItem = {
          clientId: nextUploadClientId(),
          file,
          sha256,
          state: 'queued',
          progress: emptyProgress,
        };
        newEntries.push(followerEntry);
        const list = followersByDigest.get(sha256) ?? [];
        list.push(followerEntry);
        followersByDigest.set(sha256, list);
        continue;
      }
      activeQueuedDigests.add(sha256);
      followersByDigest.set(sha256, []);
      let resolveLeader: (result?: MediaUploadResult) => void = () => undefined;
      const promise = new Promise<MediaUploadResult | undefined>((resolve) => {
        resolveLeader = resolve;
      });
      leaderResolvers.set(sha256, { promise, resolve: resolveLeader });
      const leaderEntry: UploadItem = {
        clientId: nextUploadClientId(),
        file,
        sha256,
        state: 'queued',
        progress: emptyProgress,
      };
      newEntries.push(leaderEntry);
      primaryUploadEntries.push(leaderEntry);
    }

    const errorNotices: string[] = [];
    if (invalidCount > 0) {
      errorNotices.push(t('media.invalidFilesSkipped', { count: invalidCount }));
    }
    if (oversizedNames.length > 0) {
      errorNotices.push(oversizedNames[0]!);
    }
    if (errorNotices.length > 0) {
      const noticeText = errorNotices.join(' ');
      setMessage(noticeText);
      showToast(noticeText, { variant: 'error' });
    } else if (instantDedupCount > 0) {
      const dedupText = t('media.preflightDedupToast', {
        count: instantDedupCount,
      });
      setMessage(dedupText);
      showToast(dedupText);
    }

    if (!newEntries.length) {
      setSelecting(false);
      return;
    }

    setItems((current) => [...current, ...newEntries]);
    setSelecting(false);

    // 同一批内重复副本严格等待对应主任务的已初始化 Promise，彻底消除并发竞态
    await Promise.all([
      runConcurrentPool(primaryUploadEntries, UPLOAD_POOL_CONCURRENCY, async (entry) => {
        const result = await upload(entry.clientId, entry, {
          refreshLibrary: false,
        });
        if (entry.sha256) {
          leaderResolvers.get(entry.sha256)?.resolve(result);
        }
      }),
      ...Array.from(followersByDigest.entries()).flatMap(([digest, followers]) =>
        followers.map(async (follower) => {
          const existingReady = items.find(
            (entry) => entry.sha256 === digest && entry.result,
          )?.result;
          const resolved =
            existingReady ??
            (await leaderResolvers.get(digest)?.promise) ??
            (await adminApiGateway
              .preflightMediaUploads([
                {
                  sha256: digest,
                  byteSize: follower.file.size,
                  originalName: follower.file.name,
                  mimeType: follower.file.type,
                },
              ])
              .then((rows) => rows[0]?.media)
              .catch(() => undefined));
          if (!resolved) {
            await upload(follower.clientId, follower, { refreshLibrary: false });
            return;
          }
          update(follower.clientId, {
            state:
              resolved.processingStatus === 'failed'
                ? 'failed'
                : resolved.processingStatus === 'pending'
                  ? 'processing'
                  : 'ready',
            result: resolved,
            progress: {
              loaded: follower.file.size,
              total: follower.file.size,
              percent: 100,
            },
            error: resolved.processingError ?? undefined,
          });
        }),
      ),
    ]);
    await loadLibrary({ silent: true });
  }

  function toggleSelected(id: string) {
    const removing = selectedIds.includes(id);
    setSelectedIds((current) =>
      current.includes(id)
        ? current.filter((value) => value !== id)
        : [...current, id],
    );
    if (removing) {
      clearPreparedItem(id);
    }
  }

  async function applyBatch() {
    if (!selectedIds.length) return;
    try {
      await adminApiGateway.patch(adminApiGateway.paths.mediaBatch, {
        mediaIds: selectedIds,
        copyText: copyText || null,
        folderId: editFolderId || null,
        tagIds: editTagIds,
        publicationStatus: editStatus,
      });
      adminApiGateway.invalidateCache(adminApiGateway.paths.media);
      const msg = t('media.batchUpdated', { count: selectedIds.length });
      setMessage(msg);
      showToast(msg);
      await loadLibrary();
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : t('media.batchUpdateFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    }
  }

  async function autoLink() {
    if (!selectedIds.length) return;
    try {
      const result = await adminApiGateway.post<{
        links: Array<{ mediaId: string; productIds: string[] }>;
        unmatched: string[];
      }>(adminApiGateway.paths.mediaAutoLink, { mediaIds: selectedIds });
      const msg = t('media.autoLinked', {
        linked: result.links.length,
        unmatched: result.unmatched.length,
      });
      setMessage(msg);
      showToast(msg);
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('media.autoLinkFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    }
  }

  async function findSimilar() {
    const mediaId = selectedIds[0] ?? preview?.id;
    if (!mediaId) return;
    try {
      const result = await adminApiGateway.post<{ results: SimilarMediaResult[] }>(
        adminApiGateway.paths.mediaSimilar,
        { mediaId },
      );
      setSimilarResults(result.results);
      const msg = t('media.similarFound', { count: result.results.length });
      setMessage(msg);
      showToast(msg);
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('media.similarSearchFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    }
  }

  async function exportSelectedImages() {
    const selected = library.filter((record) =>
      selectedIds.includes(record.id),
    );
    if (
      !selected.length ||
      selected.length !== selectedIds.length ||
      selected.some(
        (record) =>
          record.kind !== 'image' || record.processingStatus !== 'ready',
      )
    ) {
      const msg = t('media.exportReadyOnly');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
      return;
    }
    try {
      const exportBlob = await adminApiGateway.download(adminApiGateway.paths.mediaExport, {
        method: 'POST',
        body: JSON.stringify({
          mediaIds: selectedIds,
          watermarkText: watermarkText.trim() || undefined,
        }),
      });
      const downloadUrl = URL.createObjectURL(exportBlob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = 'media-export.zip';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 0);
      const msg = t('media.exportedImages', { count: selectedIds.length });
      setMessage(msg);
      showToast(msg);
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : t('media.exportFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    }
  }

  async function shareSelected() {
    const selected = selectedIds
      .map((id) => library.find((record) => record.id === id))
      .filter((record): record is MediaRecord => !!record);
    if (
      !selected.length ||
      selected.length > 30 ||
      selected.length !== selectedIds.length ||
      selected.some(
        (record) =>
          record.kind !== 'image' || record.processingStatus !== 'ready',
      )
    ) {
      const msg = t('media.shareLimitError');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
      return;
    }
    try {
      const text = [
        ...new Set(
          selected.map((record) => record.copyText?.trim()).filter(Boolean),
        ),
      ].join('\n');
      const fileInfo = selected.map((record) => ({
        name: record.originalName,
        type: record.mimeType,
      }));
      const canShare = supportsFileSharing(fileInfo);
      const files = selected.map((record) => preparedShareFiles[record.id]);
      const result =
        canShare && files.every((file): file is ShareableFile => !!file)
          ? await shareOrDownloadFiles(files, t('media.shareTitle'), text)
          : await (async () => {
              const copyPromise = copyShareText(text);
              const downloadPromise = downloadFiles(
                selected.map((record) => ({
                  name: record.originalName,
                  url: adminApiGateway.paths.mediaPreview(record.id, 'original'),
                })),
              );
              const [, textCopied] = await Promise.all([
                downloadPromise,
                copyPromise,
              ]);
              return { method: 'downloaded' as const, textCopied };
            })();
      const msg =
        result.method === 'shared'
          ? t('media.sharedSelected')
          : result.textCopied && text
            ? t('media.copiedAndDownloaded')
            : t('media.downloadedWithText', { text });
      setMessage(msg);
      showToast(msg);
    } catch (error) {
      const canceled = error instanceof DOMException && error.name === 'AbortError';
      const msg = canceled
        ? t('media.sharingCanceled')
        : error instanceof Error
          ? error.message
          : t('media.sharingFailed');
      setMessage(msg);
      showToast(msg, { variant: canceled ? 'default' : 'error' });
    }
  }

  async function rebuildSimilarityIndex() {
    if (pendingActionKey === 'rebuild-similarity') return;
    setPendingActionKey('rebuild-similarity');
    try {
      const result = await adminApiGateway.post<{ indexed: number; failed: number }>(
        adminApiGateway.paths.mediaSimilarityRebuild,
        {},
      );
      const msg = t('media.indexRebuilt', {
        indexed: result.indexed,
        failed: result.failed,
      });
      setMessage(msg);
      showToast(msg);
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('media.indexRebuildFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setPendingActionKey(null);
    }
  }

  async function createFolder(newName: string, onCreated?: (created: MediaFolder) => void) {
    const trimmed = newName.trim();
    if (!trimmed) return;
    try {
      const created = await adminApiGateway.post<MediaFolder>(
        adminApiGateway.paths.mediaFolders,
        { name: trimmed },
      );
      adminApiGateway.invalidateCache(adminApiGateway.paths.mediaFolders);
      setFolders((current) => [...current, created]);
      onCreated?.(created);
      showToast(t('media.folderCreated'));
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : t('media.folderCreateFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
      throw error;
    }
  }

  useEffect(() => {
    if (!preview) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPreview(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [preview]);

  async function move(index: number, offset: -1 | 1) {
    const target = index + offset;
    const next = library[target];
    const current = library[index];
    if (!current || !next) return;
    const reordered = [...library];
    reordered[index] = next;
    reordered[target] = current;
    setLibrary(reordered);
    try {
      await adminApiGateway.put(adminApiGateway.paths.mediaOrder, {
        items: reordered.map((record, sortOrder) => ({
          id: record.id,
          sortOrder,
        })),
      });
      adminApiGateway.invalidateCache(adminApiGateway.paths.media);
      showToast(t('media.orderUpdated'));
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : t('media.orderUpdateFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
      await loadLibrary();
    }
  }

  async function removeMediaItem(mediaId: string) {
    const key = `remove-${mediaId}`;
    if (pendingActionKey === key) return;
    const ok = await confirm({ description: t('media.confirmDelete') });
    if (!ok) return;
    setPendingActionKey(key);
    try {
      await adminApiGateway.delete(adminApiGateway.paths.mediaItem(mediaId));
      adminApiGateway.invalidateCache(adminApiGateway.paths.media);
      showToast(t('media.deleted'));
      await loadLibrary();
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : t('media.deleteFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setPendingActionKey(null);
    }
  }

  const uploadLabelFocusClass =
    'focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 ' +
    (selecting ? 'cursor-not-allowed opacity-55' : 'cursor-pointer');

  return (
    <section className="@container flex flex-col gap-4">
      <Card className="flex flex-wrap items-center gap-2.5 p-3.5">
        <label
          className={`relative inline-flex min-h-11 items-center justify-center rounded-[var(--ac-btn-radius)] border [border-color:var(--ac-btn-primary-border)] bg-primary px-4 py-2 text-sm font-medium text-primary-foreground [box-shadow:var(--ac-btn-shadow)] ${uploadLabelFocusClass}`}
        >
          {t('media.chooseMedia')}
          <input
            accept="image/jpeg,image/png,image/webp,video/mp4"
            capture="environment"
            className="sr-only"
            disabled={selecting}
            multiple
            onChange={(event) => void handleFiles(event)}
            type="file"
          />
        </label>
        <label
          className={`relative inline-flex min-h-11 items-center justify-center rounded-[var(--ac-btn-radius)] border [border-color:var(--ac-btn-border)] [background:var(--ac-btn-surface)] px-4 py-2 text-sm font-medium text-foreground [box-shadow:var(--ac-btn-shadow)] ${uploadLabelFocusClass}`}
        >
          {t('media.chooseFolder')}
          <input
            accept="image/jpeg,image/png,image/webp,video/mp4"
            className="sr-only"
            disabled={selecting}
            multiple
            // @ts-expect-error React 的 input 类型未声明 Chromium 目录选择属性。
            webkitdirectory=""
            onChange={(event) => void handleFiles(event)}
            type="file"
          />
        </label>
        {uploadLimits ? (
          <p className="m-0 w-full text-xs text-muted-foreground">
            {t('media.uploadLimitHint', {
              imageMax: formatByteSize(uploadLimits.maxImageBytes),
              videoMax: formatByteSize(uploadLimits.maxVideoBytes),
            })}
          </p>
        ) : null}
      </Card>
      {items.length ? (
        <p aria-live="polite" className="m-0 px-3 text-xs font-medium text-muted-foreground sm:px-0">
          {t('media.overallProgress', { percent: totalProgress })}
        </p>
      ) : null}
      {items.length ? (
        <>
          <ul aria-label={t('media.uploadQueue')} className="m-0 flex list-none flex-col divide-y divide-border border-y border-border bg-card p-0 sm:border">
            {pagedUploadItems.map((item) => (
              <li className="flex flex-wrap items-center justify-between gap-2.5 p-3.5 text-xs" key={item.clientId}>
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">{item.file.name}</span>
                <progress className="h-2 w-24 accent-primary" max="100" value={item.progress.percent} />
                <Badge variant="secondary">{item.state}</Badge>
                {item.file.type === 'video/mp4' && item.state === 'uploading' ? (
                  <Button
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const control = uploadControls.current.get(item.clientId);
                      if (control) {
                        control.paused = true;
                        update(item.clientId, { state: 'paused' });
                      }
                    }}
                  >
                    {t('media.pause')}
                  </Button>
                ) : null}
                {item.file.type === 'video/mp4' && item.state === 'paused' ? (
                  <Button
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const control = uploadControls.current.get(item.clientId);
                      if (control) {
                        control.paused = false;
                        control.resume?.();
                        control.resume = undefined;
                        update(item.clientId, { state: 'uploading' });
                      }
                    }}
                  >
                    {t('media.resume')}
                  </Button>
                ) : null}
                {item.error ? (
                  <span className="w-full text-destructive" role="alert">{item.error}</span>
                ) : null}
                {item.state === 'failed' ? (
                  <Button size="sm" type="button" variant="destructive" onClick={() => void upload(item.clientId)}>
                    {t('media.retry')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          <PaginationBar {...uploadPaginationProps} />
        </>
      ) : null}

      <Card className="flex flex-col gap-3 p-3.5">
        <div className="grid grid-cols-2 gap-2.5 [&>*]:min-w-0 @xl:grid-cols-3">
          <div className="col-span-2 min-w-0 @xl:col-span-1">
            <SelectWithAdd
              addLabel={t('media.createFolder')}
              inputPlaceholder={t('media.newFolder')}
              label={t('media.folder')}
              value={folderFilter}
              onAdd={(newName) =>
                createFolder(newName, (created) => setFolderFilter(created.id))
              }
              onChange={(event) => setFolderFilter(event.target.value)}
            >
              <option value="">{t('media.allFolders')}</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </SelectWithAdd>
          </div>
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('media.status')}
            <Select
              className="min-w-0"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
            >
              <option value="">{t('media.allStatuses')}</option>
              <option value="draft">{t('media.draft')}</option>
              <option value="published">{t('media.published')}</option>
              <option value="archived">{enumLabel('publishStatus', 'archived')}</option>
            </Select>
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('media.sort')}
            <Select
              className="min-w-0"
              value={sort}
              onChange={(event) => setSort(event.target.value as typeof sort)}
            >
              <option value="manual">{t('media.sortManual')}</option>
              <option value="name">{t('media.sortName')}</option>
              <option value="newest">{t('media.sortNewest')}</option>
            </Select>
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => setSelectedIds(library.map((record) => record.id))}
          >
            {t('media.selectVisible')}
          </Button>
          <Button
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => {
              setSelectedIds([]);
              resetPrepared();
            }}
          >
            {t('media.clearSelection')}
          </Button>
        </div>
      </Card>

      <Card aria-label={t('media.batchRegionLabel')} className="p-3.5" role="region">
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-foreground">
            <span>
              {t('media.batchHeader', { count: selectedIds.length })}
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
              {selectedIds.length
                ? t('media.batchReady')
                : t('media.batchSelectPrompt')}
              <ChevronDown aria-hidden="true" className="size-4 shrink-0 transition-transform duration-200 group-open:rotate-180" />
            </span>
          </summary>
          <div className="mt-3 flex flex-col gap-3 border-t border-border pt-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('media.copyText')}
              <Textarea
                value={copyText}
                onChange={(event) => setCopyText(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('media.watermarkOptional')}
              <Input
                maxLength={100}
                value={watermarkText}
                onChange={(event) => setWatermarkText(event.target.value)}
              />
            </label>
            <div className="grid grid-cols-[1.25fr_0.75fr] gap-2 [&>*]:min-w-0">
              <SelectWithAdd
                addLabel={t('media.createFolder')}
                inputPlaceholder={t('media.newFolder')}
                label={t('media.targetFolder')}
                value={editFolderId}
                onAdd={(newName) =>
                  createFolder(newName, (created) => setEditFolderId(created.id))
                }
                onChange={(event) => setEditFolderId(event.target.value)}
              >
                <option value="">{t('media.rootFolder')}</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
              </SelectWithAdd>
              <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
                {t('media.publication')}
                <Select
                  className="min-w-0"
                  value={editStatus}
                  onChange={(event) =>
                    setEditStatus(event.target.value as typeof editStatus)
                  }
                >
                  <option value="draft">{t('media.draft')}</option>
                  <option value="published">{t('media.published')}</option>
                  <option value="archived">{enumLabel('publishStatus', 'archived')}</option>
                </Select>
              </label>
            </div>
            <TaxonomyChecklistWithAdd
              addLabel={t('media.createTag')}
              createdToastMessage={t('media.tagCreated')}
              inputPlaceholder={t('media.newTag')}
              items={tags}
              kind="mediaTag"
              legend={t('media.tags')}
              selectedIds={editTagIds}
              onCreated={(created) =>
                setTags((current) => [...current, created])
              }
              onToggleId={(tagId) =>
                setEditTagIds((current) =>
                  current.includes(tagId)
                    ? current.filter((id) => id !== tagId)
                    : [...current, tagId],
                )
              }
            />
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!selectedIds.length}
                size="sm"
                type="button"
                onClick={() => void applyBatch()}
              >
                {t('media.applyBatch')}
              </Button>
              <Button
                disabled={!selectedIds.length}
                size="sm"
                type="button"
                variant="outline"
                onClick={() => void exportSelectedImages()}
              >
                {t('media.exportSelected')}
              </Button>
              <Button
                disabled={
                  !selectedIds.length ||
                  selectedIds.length > 30 ||
                  selectedIds.some((id) => preparingShareIds.includes(id))
                }
                size="sm"
                type="button"
                variant="outline"
                onClick={() => void shareSelected()}
              >
                {t('media.shareSelected')}
              </Button>
              <Button
                disabled={!selectedIds.length}
                size="sm"
                type="button"
                variant="secondary"
                onClick={() => void autoLink()}
              >
                {t('media.autoLinkBtn')}
              </Button>
              <Button
                disabled={!selectedIds.length && !preview}
                size="sm"
                type="button"
                variant="secondary"
                onClick={() => void findSimilar()}
              >
                {t('media.findSimilarBtn')}
              </Button>
              <Button
                disabled={pendingActionKey === 'rebuild-similarity'}
                size="sm"
                type="button"
                variant="ghost"
                onClick={() => void rebuildSimilarityIndex()}
              >
                {t('media.rebuildIndexBtn')}
              </Button>
            </div>
          </div>
        </details>
      </Card>

      {similarResults.length ? (
        <Card aria-label={t('media.similarResults')} className="flex flex-col gap-2.5 p-3.5" role="region">
          <h2 className="m-0 text-sm font-semibold text-foreground">{t('media.similarResults')}</h2>
          <ul className="m-0 flex list-none flex-col divide-y divide-border border-y border-border p-0 text-xs text-foreground">
            {pagedSimilarResults.map((result) => (
              <li className="py-2" key={result.media.id}>
                {result.media.originalName} ·{' '}
                {Math.round(result.similarity * 100)}% · {enumLabel('similarityReason', result.reason)}
                {result.products.length
                  ? ` · ${result.products.map((product) => product.name).join(', ')}`
                  : ''}
              </li>
            ))}
          </ul>
          <PaginationBar {...similarPaginationProps} />
        </Card>
      ) : null}

      <div className="flex flex-col gap-2.5">
        <h2 className="m-0 px-3 text-sm font-semibold text-foreground sm:px-0">{t('media.storedHeading')}</h2>
        {message ? (
          <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
            {message}
          </p>
        ) : null}
        {loading ? (
          <MobileInlineLoading label={t('media.loading')} />
        ) : library.length ? (
          <>
          <ul className="m-0 flex list-none flex-col divide-y divide-border border-y border-border bg-card p-0 sm:border">
            {pagedLibrary.map((record, pageIdx) => {
              const index = (mediaPage - 1) * mediaPageSize + pageIdx;
              return (
              <li className="flex items-start gap-2.5 p-2.5 sm:gap-3 sm:p-3.5" key={record.id}>
                <button
                  aria-label={record.originalName}
                  aria-pressed={selectedIds.includes(record.id)}
                  className={`flex aspect-square size-16 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-[var(--ac-panel-radius)] border bg-muted p-0 transition-colors ${
                    selectedIds.includes(record.id)
                      ? 'border-primary ring-2 ring-primary/40'
                      : 'border-border hover:border-primary/60'
                  }`}
                  type="button"
                  onClick={() => toggleSelected(record.id)}
                >
                  {record.kind === 'video' ? (
                    <span className="text-sm text-muted-foreground" aria-hidden="true">▶</span>
                  ) : (
                    <img
                      alt={record.originalName}
                      className="size-full object-cover"
                      loading="lazy"
                      src={adminApiGateway.paths.mediaPreview(record.id, 'thumbnail')}
                    />
                  )}
                </button>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <label className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <input
                      checked={selectedIds.includes(record.id)}
                      className="size-4 shrink-0 accent-primary"
                      type="checkbox"
                      onChange={() => toggleSelected(record.id)}
                    />
                    <span className="min-w-0 truncate">{record.originalName}</span>
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <Badge variant="secondary">{enumLabel('mediaKind', record.kind)}</Badge>
                    <Badge variant={record.publicationStatus === 'published' ? 'brand' : 'outline'}>
                      {enumLabel('publishStatus', record.publicationStatus)}
                    </Badge>
                    {record.kind === 'video' && record.processingStatus !== 'ready' ? (
                      <Badge variant={record.processingStatus === 'failed' ? 'destructive' : 'secondary'}>
                        {record.processingStatus === 'failed'
                          ? t('media.processingFailed')
                          : t('media.processingPending')}
                      </Badge>
                    ) : null}
                    {record.tags.length ? (
                      <span>{`#${record.tags.map((tag) => tag.name).join(' #')}`}</span>
                    ) : null}
                  </div>
                  {record.copyText ? <small className="text-xs text-muted-foreground">— {record.copyText}</small> : null}
                  {record.processingError ? (
                    <small className="text-xs text-destructive">{record.processingError}</small>
                  ) : null}
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button
                      disabled={record.kind === 'video' && record.processingStatus !== 'ready'}
                      size="sm"
                      type="button"
                      variant="outline"
                      onClick={() => setPreview(record)}
                    >
                      {t('media.preview')}
                    </Button>
                    {record.kind === 'video' && record.processingStatus !== 'ready' ? (
                      <Button
                        disabled={pendingActionKey === `retry-${record.id}`}
                        size="sm"
                        type="button"
                        variant={record.processingStatus === 'failed' ? 'destructive' : 'outline'}
                        onClick={() => void retryLibraryMedia(record.id)}
                      >
                        {t('media.retry')}
                      </Button>
                    ) : null}
                    <Button
                      disabled={index === 0}
                      size="sm"
                      type="button"
                      variant="outline"
                      onClick={() => void move(index, -1)}
                    >
                      {t('media.up')}
                    </Button>
                    <Button
                      disabled={index === library.length - 1}
                      size="sm"
                      type="button"
                      variant="outline"
                      onClick={() => void move(index, 1)}
                    >
                      {t('media.down')}
                    </Button>
                    <Button
                      disabled={pendingActionKey === `remove-${record.id}`}
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => void removeMediaItem(record.id)}
                    >
                      {t('media.delete')}
                    </Button>
                  </div>
                </div>
              </li>
              );
            })}
          </ul>
          <PaginationBar {...libraryPaginationProps} />
          </>
        ) : (
          <MobileInlineEmpty
            title={t('media.empty')}
          />
        )}
      </div>
      <Dialog
        open={Boolean(preview && preview.kind === 'video')}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPreview(null);
        }}
      >
        <DialogContent
          aria-label={t('media.previewAriaLabel')}
          className="w-[min(calc(100vw-2rem),32rem)] shadow-[var(--ac-shadow-md)]"
        >
          <DialogHeader>
            <DialogTitle className="truncate">
              {preview?.originalName || t('media.previewAriaLabel')}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {t('media.previewAriaLabel')}
            </DialogDescription>
          </DialogHeader>
          {preview && preview.kind === 'video' ? (
            <div className="p-3.5">
              <video
                className="max-h-[75dvh] w-full rounded-[var(--ac-panel-radius)] bg-[var(--ac-media-stage)] object-contain"
                controls
                poster={adminApiGateway.paths.mediaPreview(preview.id, 'thumbnail')}
                src={adminApiGateway.paths.mediaPreview(preview.id, 'original')}
              />
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
      <ImageLightbox
        alt={preview?.originalName ?? ''}
        closeLabel={t('common.close')}
        open={Boolean(preview && preview.kind !== 'video')}
        src={
          preview && preview.kind !== 'video'
            ? adminApiGateway.paths.mediaPreview(preview.id, 'medium')
            : null
        }
        testId="admin-media-image-lightbox"
        title={t('media.previewAriaLabel')}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPreview(null);
        }}
      />
      <StorageRecycleBinCard onRestored={() => void loadLibrary()} />
    </section>
  );
}
