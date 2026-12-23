import {
  SharePosterDialog,
  type SharePosterTarget,
} from '@/components/share-poster-dialog.js';

export type AdminShareTarget = SharePosterTarget;

interface AdminShareDialogProps {
  target: AdminShareTarget | null;
  onClose: () => void;
}

export function AdminShareDialog({ target, onClose }: AdminShareDialogProps) {
  return <SharePosterDialog mode="admin" target={target} onClose={onClose} />;
}
