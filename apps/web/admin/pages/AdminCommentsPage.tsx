import { useEffect, useState } from "react";
import { appPaths } from "@album-commerce/contracts";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { FilterCard } from "@/components/filter-card.js";
import { Select } from "@/components/ui/select.js";
import { showToast } from "@/components/ui/toast.js";
import { useConfirm } from "@/components/ui/confirm-dialog.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { MobileInlineEmpty } from "@/components/mobile-inline-empty.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { useI18n } from "@/design-system.js";
import { usePendingKey } from "@/state/usePendingKey.js";
import { type AdminComment } from "./shared.js";

export function AdminCommentsPage() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [comments, setComments] = useState<AdminComment[]>([]);
  const [statusFilter, setStatusFilter] = useState<
    'pending' | 'approved' | 'hidden' | 'deleted' | 'all'
  >('pending');
  const {
    pagedItems: pagedComments,
    paginationProps: commentPaginationProps,
  } = useListPagination(comments, 20);
  const [loading, setLoading] = useState(true);
  const { pendingKey: pendingCommentId, run: runCommentAction } = usePendingKey();
  const [message, setMessage] = useState<string | null>(null);
  const load = () => {
    setLoading(true);
    const url =
      statusFilter === 'all'
        ? adminApiGateway.paths.comments
        : adminApiGateway.withQuery(adminApiGateway.paths.comments, { status: statusFilter });
    void adminApiGateway.get<AdminComment[]>(url)
      .then((rows) => {
        setComments(rows);
        setMessage(null);
      })
      .catch((error) =>
        setMessage(
          error instanceof Error ? error.message : t('admin.comments.loadFailed'),
        ),
      )
      .finally(() => setLoading(false));
  };
  // 仅随审核状态筛选变化拉取评论列表
  useEffect(load, [statusFilter]);
  function moderate(id: string, action: 'approve' | 'hide' | 'restore') {
    return runCommentAction(id, async () => {
      try {
        await adminApiGateway.post(adminApiGateway.paths.commentAction(id, action));
        showToast(
          action === 'approve'
            ? t('admin.comments.approved')
            : action === 'hide'
              ? t('admin.comments.hidden')
              : t('admin.comments.restored'),
        );
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.comments.moderationFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }
  function remove(id: string) {
    return runCommentAction(id, async () => {
      if (!(await confirm({ description: t('admin.comments.confirmDelete') })))
        return;
      try {
        await adminApiGateway.delete(adminApiGateway.paths.comment(id));
        showToast(t('admin.comments.deleted'));
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.comments.deleteFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }
  return (
    <section className="@container flex flex-col gap-2.5 sm:gap-3.5">
      <FilterCard summary={t('admin.comments.filterStatus')} variant="collapsible">
        <label className="mt-2 flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          {t('admin.comments.filterStatus')}
          <Select
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(event.target.value as typeof statusFilter)
            }
          >
            <option value="pending">{t('admin.comments.statusPending')}</option>
            <option value="approved">{t('admin.comments.statusApproved')}</option>
            <option value="hidden">{t('admin.comments.statusHidden')}</option>
            <option value="deleted">{t('admin.comments.statusDeleted')}</option>
            <option value="all">{t('admin.comments.all')}</option>
          </Select>
        </label>
      </FilterCard>
      {message ? (
        <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
          {message}
        </p>
      ) : null}
      {loading ? (
        <MobileInlineLoading
          label={t('admin.comments.loading')}
          variant="list"
        />
      ) : null}
      {!loading && comments.length === 0 ? (
        <MobileInlineEmpty
          title={t('admin.comments.empty')}
        />
      ) : null}
      {!loading && comments.length > 0 ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-border border-y border-border bg-card p-0 sm:border">
          {pagedComments.map((comment) => {
            const targetTypeLabel =
              comment.targetType === 'album'
                ? t('admin.leads.targetAlbum')
                : t('admin.leads.targetProduct');
            const targetHref =
              comment.targetSlug && comment.targetType === 'album'
                ? appPaths.album(comment.targetSlug)
                : comment.targetSlug
                  ? appPaths.product(comment.targetSlug)
                  : null;
            const statusLabel =
              comment.status === 'approved'
                ? t('admin.comments.statusApproved')
                : comment.status === 'hidden'
                  ? t('admin.comments.statusHidden')
                  : comment.status === 'deleted'
                    ? t('admin.comments.statusDeleted')
                    : t('admin.comments.statusPending');
            return (
              <li className="flex flex-col gap-2.5 p-3.5" key={comment.id}>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <strong className="text-sm font-semibold text-foreground">
                      {comment.displayName || t('admin.common.visitor')} · {targetTypeLabel}
                    </strong>
                    {comment.targetTitle ? (
                      targetHref ? (
                        <a
                          className="truncate text-xs font-medium text-primary underline underline-offset-2"
                          href={targetHref}
                          rel="noreferrer"
                          target="_blank"
                        >
                          {comment.targetTitle}
                        </a>
                      ) : (
                        <span className="truncate text-xs text-muted-foreground">
                          {comment.targetTitle}
                        </span>
                      )
                    ) : null}
                  </div>
                  <Badge
                    className="shrink-0 whitespace-nowrap"
                    variant={comment.status === 'approved' ? 'brand' : 'secondary'}
                  >
                    {statusLabel}
                  </Badge>
                </div>
                <p className="m-0 text-sm leading-relaxed text-foreground">
                  {comment.body}
                </p>
                <div className="flex flex-wrap gap-2 border-t border-border/60 pt-2.5">
                  {comment.status === 'deleted' ? (
                    <Button
                      disabled={pendingCommentId === comment.id}
                      size="sm"
                      type="button"
                      variant="outline"
                      onClick={() => void moderate(comment.id, 'restore')}
                    >
                      {t('admin.comments.restore')}
                    </Button>
                  ) : (
                    <>
                      {comment.status !== 'approved' ? (
                        <Button
                          disabled={pendingCommentId === comment.id}
                          size="sm"
                          type="button"
                          onClick={() => void moderate(comment.id, 'approve')}
                        >
                          {t('admin.comments.approve')}
                        </Button>
                      ) : null}
                      {comment.status !== 'hidden' ? (
                        <Button
                          disabled={pendingCommentId === comment.id}
                          size="sm"
                          type="button"
                          variant="outline"
                          onClick={() => void moderate(comment.id, 'hide')}
                        >
                          {t('admin.comments.hide')}
                        </Button>
                      ) : null}
                      <Button
                        disabled={pendingCommentId === comment.id}
                        size="sm"
                        type="button"
                        variant="ghost"
                        onClick={() => void remove(comment.id)}
                      >
                        {t('admin.common.delete')}
                      </Button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {!loading && comments.length > 0 ? (
        <PaginationBar {...commentPaginationProps} />
      ) : null}
    </section>
  );
}
export default AdminCommentsPage;
