import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Lock, Share2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge.js';
import { Button } from '@/components/ui/button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.js';
import { Input } from '@/components/ui/input.js';
import { PasswordInput } from '@/components/password-input.js';
import { SelectWithAdd } from '@/components/select-with-add.js';
import { showToast } from '@/components/ui/toast.js';
import { useConfirm } from '@/components/ui/confirm-dialog.js';
import { PaginationBar, useListPagination } from '@/components/pagination-bar.js';
import { MobileInlineLoading } from '@/components/mobile-inline-loading.js';
import { useI18n } from '@/design-system.js';
import { adminApiGateway } from '@/lib/admin-api-gateway.js';
import { formatDateTime } from '@/lib/locale-format.js';
import { usePayloadIdempotencyKey } from '@/state/useIdempotencyKey.js';
import type { AdminPricingGroup, AdminShareLink } from '../pages/shared.js';
import type { AdminShareTarget } from './AdminShareDialog.js';

export interface AdminPrivateShareTarget {
  id: string;
  title: string;
  slug: string;
  coverUrl?: string | null;
}

interface AdminPrivateShareDialogProps {
  target: AdminPrivateShareTarget | null;
  onClose: () => void;
  onOpenPosterShare?: (shareTarget: AdminShareTarget) => void;
}

function computePreviewExpiresAt(daysInput: string): Date {
  const days = Math.min(365, Math.max(1, Math.floor(Number(daysInput) || 7)));
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

/**
 * 私密相册一次性分享弹窗：默认 7 天可调有效期（1-365 天）、可选密码与客户定价组，并支持列表与吊销。
 */
export function AdminPrivateShareDialog({
  target,
  onClose,
  onOpenPosterShare,
}: AdminPrivateShareDialogProps) {
  const { locale, timeZone, t } = useI18n();
  const confirm = useConfirm();
  const shareLinkIdem = usePayloadIdempotencyKey();

  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [shareLinks, setShareLinks] = useState<AdminShareLink[]>([]);
  const [activeLinksOnly, setActiveLinksOnly] = useState(true);
  const [pricingGroups, setPricingGroups] = useState<AdminPricingGroup[]>([]);
  const [sharePricingGroupId, setSharePricingGroupId] = useState('');
  const [shareDays, setShareDays] = useState('7');
  const [sharePassword, setSharePassword] = useState('');
  const [createdShareUrl, setCreatedShareUrl] = useState<string | null>(null);
  const [createdShareCode, setCreatedShareCode] = useState<string | null>(null);
  const [revokingShareId, setRevokingShareId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const visibleShareLinks = activeLinksOnly
    ? shareLinks.filter(
        (link) =>
          !link.revokedAt &&
          !link.redeemedAt &&
          new Date(link.expiresAt) > new Date(),
      )
    : shareLinks;

  const {
    pagedItems: pagedShareLinks,
    paginationProps: shareLinkPaginationProps,
  } = useListPagination(visibleShareLinks, 10);

  const loadShareData = useCallback(
    async (albumId: string, signal?: AbortSignal) => {
      setLoading(true);
      try {
        const [loadedShareLinks, loadedPricingGroups] = await Promise.all([
          adminApiGateway.get<AdminShareLink[]>(
            adminApiGateway.paths.albumShareLinks(albumId),
            { signal },
          ),
          adminApiGateway.get<AdminPricingGroup[]>(
            adminApiGateway.paths.pricingGroups,
            { signal },
          ),
        ]);
        if (signal?.aborted) return;
        setShareLinks(loadedShareLinks);
        setPricingGroups(loadedPricingGroups);
        setErrorMessage(null);
      } catch (error: unknown) {
        if (
          signal?.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return;
        }
        setErrorMessage(
          error instanceof Error ? error.message : t('admin.albumEditor.loadFailed'),
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [t],
  );

  useEffect(() => {
    if (!target) {
      setShareLinks([]);
      setSharePassword('');
      setSharePricingGroupId('');
      setCreatedShareUrl(null);
      setCreatedShareCode(null);
      setErrorMessage(null);
      return;
    }
    setShareDays('7');
    setSharePassword('');
    setSharePricingGroupId('');
    setCreatedShareUrl(null);
    setCreatedShareCode(null);
    setErrorMessage(null);
    const controller = new AbortController();
    void loadShareData(target.id, controller.signal);
    return () => controller.abort();
  }, [loadShareData, target]);

  if (!target) return null;

  const shareLinkStateLabel = (link: AdminShareLink) => {
    if (link.revokedAt) return t('admin.albumEditor.stateRevoked');
    if (link.redeemedAt) return t('admin.albumEditor.stateUsed');
    if (new Date(link.expiresAt) <= new Date()) {
      return t('admin.albumEditor.stateExpired');
    }
    return t('admin.albumEditor.stateActive');
  };

  async function createShareLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target || submitting) return;
    setSubmitting(true);
    setErrorMessage(null);
    setCreatedShareUrl(null);
    setCreatedShareCode(null);
    const previewExpiresAt = computePreviewExpiresAt(shareDays);
    const payload = {
      expiresAt: previewExpiresAt.toISOString(),
      password: sharePassword || undefined,
      pricingGroupId: sharePricingGroupId || null,
    };
    try {
      const created = await adminApiGateway.postIdempotent<
        AdminShareLink & { url: string; shortCode?: string }
      >(
        adminApiGateway.paths.albumShareLinks(target.id),
        payload,
        shareLinkIdem.getKey(payload),
      );
      shareLinkIdem.reset();
      setCreatedShareUrl(created.url);
      setCreatedShareCode(created.shortCode ?? null);
      setSharePassword('');
      setShareLinks(
        await adminApiGateway.get<AdminShareLink[]>(
          adminApiGateway.paths.albumShareLinks(target.id),
        ),
      );
      showToast(t('admin.albumEditor.shareCreated'));
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('admin.albumEditor.shareCreateFailed');
      setErrorMessage(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setSubmitting(false);
    }
  }

  async function revokeShareLink(shareLinkId: string) {
    if (!target || revokingShareId === shareLinkId) return;
    if (
      !(await confirm({
        description: t('admin.albumEditor.confirmRevokeShare'),
        variant: 'destructive',
      }))
    ) {
      return;
    }
    setRevokingShareId(shareLinkId);
    try {
      await adminApiGateway.delete(
        adminApiGateway.paths.albumShareLink(target.id, shareLinkId),
      );
      setShareLinks(
        await adminApiGateway.get<AdminShareLink[]>(
          adminApiGateway.paths.albumShareLinks(target.id),
        ),
      );
      showToast(t('admin.albumEditor.shareRevoked'));
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('admin.albumEditor.shareRevokeFailed');
      setErrorMessage(msg);
      showToast(msg, { variant: 'error' });
    } finally {
      setRevokingShareId(null);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="w-[min(calc(100vw-2rem),32rem)] shadow-[var(--ac-shadow-md)]"
        data-testid="private-share-dialog"
      >
        <DialogHeader
          className="px-5 py-3.5"
          closeLabel={t('admin.shareDialog.closeAria')}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Lock className="size-4 shrink-0 text-muted-foreground" />
            <DialogTitle className="truncate text-base">
              {t('admin.albums.privateShareBtn')} · {target.title}
            </DialogTitle>
          </div>
          <DialogDescription className="sr-only">
            {t('admin.albums.privateShareBtn')} · {target.title}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5">

        {errorMessage ? (
          <p
            className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive"
            role="alert"
          >
            {errorMessage}
          </p>
        ) : null}

        <form className="flex flex-col gap-3" onSubmit={createShareLink}>
          <div className="grid grid-cols-[1.3fr_0.7fr] gap-2 [&>*]:min-w-0">
            <SelectWithAdd
              addLabel={t('pricing.createGroupBtn')}
              inputPlaceholder={t('pricing.groupName')}
              label={t('admin.albumEditor.pricingGroupOptional')}
              value={sharePricingGroupId}
              onAdd={async (newName) => {
                const created = await adminApiGateway.post<AdminPricingGroup>(
                  adminApiGateway.paths.pricingGroups,
                  { name: newName },
                );
                setPricingGroups((current) => [...current, created]);
                setSharePricingGroupId(created.id);
                showToast(t('pricing.groupCreated'));
              }}
              onChange={(event) => setSharePricingGroupId(event.target.value)}
            >
              <option value="">{t('admin.albumEditor.publicBasePrices')}</option>
              {pricingGroups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </SelectWithAdd>
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
              <span className="truncate">{t('admin.albumEditor.shareValidDays')}</span>
              <Input
                data-testid="private-share-days-input"
                inputMode="numeric"
                max={365}
                min={1}
                required
                type="number"
                value={shareDays}
                onChange={(event) => setShareDays(event.target.value)}
              />
            </label>
          </div>
          <p className="m-0 text-[11px] font-normal text-muted-foreground">
            {t('admin.albumEditor.shareValidDaysHint')} · {t('admin.albumEditor.expiresLabel')}{' '}
            {formatDateTime(computePreviewExpiresAt(shareDays), locale, timeZone)}
          </p>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('admin.albumEditor.sharePasswordOptional')}
            <PasswordInput
              autoComplete="new-password"
              maxLength={200}
              minLength={8}
              value={sharePassword}
              onChange={(event) => setSharePassword(event.target.value)}
            />
          </label>
          <div>
            <Button disabled={submitting} size="sm" type="submit">
              {t('admin.albumEditor.createOneTimeLink')}
            </Button>
          </div>
        </form>

        {createdShareUrl ? (
          <div
            className="flex flex-col gap-2 rounded-[var(--ac-panel-radius)] border border-border bg-muted/40 p-3"
            role="status"
          >
            <strong className="text-xs font-semibold text-foreground">
              {t('admin.albumEditor.copyLinkNow')}
            </strong>
            <span className="text-xs text-muted-foreground">
              {t('admin.albumEditor.secretShownOnce')}
            </span>
            <code className="break-all rounded-[var(--ac-panel-radius)] border border-border bg-card px-2 py-1 text-xs text-foreground">
              {createdShareUrl}
            </code>
            {onOpenPosterShare ? (
              <div>
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => {
                    onClose();
                    onOpenPosterShare({
                      title: target.title,
                      targetType: 'share',
                      targetKey: createdShareCode ?? target.slug,
                      shortCode: createdShareCode,
                      coverUrl: target.coverUrl,
                    });
                  }}
                >
                  <Share2 className="size-3.5" />
                  {t('common.share')}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {loading ? (
          <MobileInlineLoading label={t('common.loading')} variant="list" />
        ) : null}

        {!loading && shareLinks.length > 0 ? (
          <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">
                {t('admin.albumEditor.shareLinksTitle')}
              </span>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  checked={activeLinksOnly}
                  className="size-4 shrink-0 accent-primary"
                  type="checkbox"
                  onChange={(event) => setActiveLinksOnly(event.target.checked)}
                />
                {t('admin.albumEditor.activeLinksOnly')}
              </label>
            </div>
            {visibleShareLinks.length > 0 ? (
              <>
                <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-[var(--ac-panel-radius)] border border-border p-0">
                  {pagedShareLinks.map((link) => (
                    <li
                      className="flex flex-wrap items-center justify-between gap-2 p-3"
                      key={link.id}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <Badge variant={link.revokedAt ? 'outline' : 'secondary'}>
                            {shareLinkStateLabel(link)}
                          </Badge>
                        </div>
                        <p className="m-0 mt-1 text-xs text-muted-foreground">
                          {t('admin.albumEditor.expiresLabel')}{' '}
                          {formatDateTime(link.expiresAt, locale, timeZone)}
                          {link.passwordProtected
                            ? t('admin.albumEditor.passwordTag')
                            : ''}{' '}
                          {link.pricingGroupId
                            ? ` — ${t('admin.albumEditor.pricingGroupTag')} ${pricingGroups.find((group) => group.id === link.pricingGroupId)?.name ?? t('admin.albumEditor.assigned')}`
                            : t('admin.albumEditor.basePricingTag')}
                        </p>
                      </div>
                      {!link.revokedAt ? (
                        <Button
                          disabled={revokingShareId === link.id}
                          size="sm"
                          type="button"
                          variant="outline"
                          onClick={() => void revokeShareLink(link.id)}
                        >
                          {t('admin.albumEditor.revoke')}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
                <PaginationBar {...shareLinkPaginationProps} />
              </>
            ) : null}
          </div>
        ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
