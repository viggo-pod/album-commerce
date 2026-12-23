import { useEffect, useState } from 'react';
import { supportsFileSharing, type ShareableFile } from '@/lib/file-sharing.js';

export interface SharePreparationSource {
  id: string;
  originalName: string;
  mimeType: string;
  fetchUrl: string;
}

/** 预加载待分享图片文件并管理准备中/失败状态，避免页面重复嵌套回调。 */
export function useShareFilePreparation({
  selectedItems,
  maxFiles,
  loadBlob,
  fallbackErrorMessage,
  onError,
}: {
  selectedItems: SharePreparationSource[];
  maxFiles: number;
  loadBlob: (item: SharePreparationSource) => Promise<Blob>;
  fallbackErrorMessage: string;
  onError?: (message: string) => void;
}) {
  const [preparedShareFiles, setPreparedShareFiles] = useState<
    Record<string, ShareableFile>
  >({});
  const [preparingShareIds, setPreparingShareIds] = useState<string[]>([]);
  const [failedShareIds, setFailedShareIds] = useState<string[]>([]);

  useEffect(() => {
    if (
      !selectedItems.length ||
      selectedItems.length > maxFiles ||
      !supportsFileSharing(
        selectedItems.map((item) => ({ name: item.originalName, type: item.mimeType })),
      )
    ) {
      return;
    }

    const pending = selectedItems.filter(
      (item) =>
        !preparedShareFiles[item.id] &&
        !preparingShareIds.includes(item.id) &&
        !failedShareIds.includes(item.id),
    );
    if (!pending.length) return;

    let active = true;
    setPreparingShareIds((current) => [...current, ...pending.map((item) => item.id)]);

    const prepareOne = async (item: SharePreparationSource) => {
      try {
        const blob = await loadBlob(item);
        if (!active) return;
        setPreparedShareFiles((current) => ({
          ...current,
          [item.id]: { name: item.originalName, blob },
        }));
      } catch (error) {
        if (!active) return;
        setFailedShareIds((current) =>
          current.includes(item.id) ? current : [...current, item.id],
        );
        onError?.(error instanceof Error ? error.message : fallbackErrorMessage);
      } finally {
        if (active) {
          setPreparingShareIds((current) => current.filter((id) => id !== item.id));
        }
      }
    };

    void Promise.all(pending.map(prepareOne));
    return () => {
      active = false;
    };
  }, [
    failedShareIds,
    fallbackErrorMessage,
    loadBlob,
    maxFiles,
    onError,
    preparedShareFiles,
    preparingShareIds,
    selectedItems,
  ]);

  function clearPreparedItem(id: string) {
    setPreparedShareFiles((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    setFailedShareIds((current) => current.filter((value) => value !== id));
  }

  function resetPrepared() {
    setPreparedShareFiles({});
    setFailedShareIds([]);
  }

  return {
    preparedShareFiles,
    preparingShareIds,
    failedShareIds,
    clearPreparedItem,
    resetPrepared,
  };
}
