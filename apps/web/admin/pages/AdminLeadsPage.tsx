import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { appPaths } from "@album-commerce/contracts";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { FilterCard } from "@/components/filter-card.js";
import { Textarea } from "@/components/ui/input.js";
import { SearchInput } from "@/components/search-input.js";
import { Select } from "@/components/ui/select.js";
import { showToast } from "@/components/ui/toast.js";
import { useConfirm } from "@/components/ui/confirm-dialog.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { MobileInlineEmpty } from "@/components/mobile-inline-empty.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { useI18n } from "@/design-system.js";
import { useDebouncedValue } from "@/state/useDebouncedValue.js";
import { usePendingKey } from "@/state/usePendingKey.js";
import { type AdminLead } from "./shared.js";

const LEAD_PAGE_SIZE = 20;

const LEAD_STATUS_PARAMS = ['new', 'contacted', 'closed'] as const;
const LEAD_TARGET_TYPE_PARAMS = ['album', 'product'] as const;

function parseFilterParam<T extends string>(value: string | null, allowed: readonly T[]): 'all' | T {
  return value && (allowed as readonly string[]).includes(value) ? (value as T) : 'all';
}

export function AdminLeadsPage() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [searchParams] = useSearchParams();
  const focusedLeadId = searchParams.get('leadId')?.trim() || null;

  const [leads, setLeads] = useState<AdminLead[]>([]);
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<'all' | AdminLead['status']>(() =>
    parseFilterParam(searchParams.get('status'), LEAD_STATUS_PARAMS),
  );
  const [targetTypeFilter, setTargetTypeFilter] = useState<'all' | 'album' | 'product'>(() =>
    parseFilterParam(searchParams.get('targetType'), LEAD_TARGET_TYPE_PARAMS),
  );
  const [keyword, setKeyword] = useState<string>(() => searchParams.get('q')?.trim() ?? '');
  const [debouncedKeyword, flushKeyword, keywordRevision] = useDebouncedValue(keyword, 600);
  const [loading, setLoading] = useState(true);
  const { pendingKey: pendingLeadId, run: runLeadAction } = usePendingKey();
  const [error, setError] = useState<string | null>(null);
  const scrolledFocusIdRef = useRef<string | null>(null);

  // 响应动态页带参二次跳转
  useEffect(() => {
    const nextStatus = parseFilterParam(searchParams.get('status'), LEAD_STATUS_PARAMS);
    const nextTarget = parseFilterParam(searchParams.get('targetType'), LEAD_TARGET_TYPE_PARAMS);
    const nextKeyword = searchParams.get('q')?.trim() ?? '';
    setStatus(nextStatus);
    setTargetTypeFilter(nextTarget);
    setKeyword(nextKeyword);
    scrolledFocusIdRef.current = null;
  }, [searchParams]);

  const filteredLeads = useMemo(() => {
    const trimmed = debouncedKeyword.trim().toLowerCase();
    return leads.filter((lead) => {
      if (targetTypeFilter !== 'all' && lead.targetType !== targetTypeFilter) {
        return false;
      }
      if (!trimmed) return true;
      return [lead.name, lead.contact, lead.message, lead.note, lead.targetTitle, lead.id]
        .filter(Boolean)
        .some((item) => String(item).toLowerCase().includes(trimmed));
    });
  }, [debouncedKeyword, leads, targetTypeFilter]);

  const {
    page: leadPage,
    setPage: setLeadPage,
    pageSize: leadPageSize,
    pagedItems: pagedLeads,
    paginationProps: leadPaginationProps,
  } = useListPagination(filteredLeads, LEAD_PAGE_SIZE);

  const load = () => {
    setLoading(true);
    const query = status === 'all' ? '' : `?status=${status}`;
    void adminApiGateway.get<AdminLead[]>(`${adminApiGateway.paths.leads}${query}`)
      .then((rows) => {
        setLeads(rows);
        setNotesById(
          Object.fromEntries(rows.map((row) => [row.id, row.note ?? ''])),
        );
        setError(null);
      })
      .catch(() => setError(t('admin.leads.loadFailed')))
      .finally(() => setLoading(false));
  };
  // 随询价状态筛选或主动点击搜索按钮拉取列表
  useEffect(load, [status, keywordRevision]);

  // 定位目标 leadId：自动翻到对应页码并平滑滚动到高亮条目
  useEffect(() => {
    if (!focusedLeadId || loading) return;
    const targetIndex = filteredLeads.findIndex((item) => item.id === focusedLeadId);
    if (targetIndex < 0) return;
    const targetPage = Math.floor(targetIndex / leadPageSize) + 1;
    if (leadPage !== targetPage) {
      setLeadPage(targetPage);
      return;
    }
    if (scrolledFocusIdRef.current === focusedLeadId) return;
    const targetEl = document.querySelector<HTMLElement>(`[data-lead-id="${focusedLeadId}"]`);
    if (targetEl) {
      scrolledFocusIdRef.current = focusedLeadId;
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [filteredLeads, focusedLeadId, leadPage, leadPageSize, loading, setLeadPage]);

  function update(
    lead: AdminLead,
    patch: { status?: AdminLead['status']; note?: string | null },
  ) {
    return runLeadAction(lead.id, async () => {
      try {
        await adminApiGateway.patch(adminApiGateway.paths.lead(lead.id), patch);
        showToast(t('admin.leads.updated'));
        load();
      } catch {
        const msg = t('admin.leads.updateFailed');
        setError(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }

  function remove(lead: AdminLead) {
    return runLeadAction(lead.id, async () => {
      if (!(await confirm({ description: t('admin.leads.confirmDelete') }))) return;
      try {
        await adminApiGateway.delete(adminApiGateway.paths.lead(lead.id));
        showToast(t('admin.leads.deleted'));
        load();
      } catch {
        const msg = t('admin.leads.deleteFailed');
        setError(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }

  return (
    <section className="@container flex flex-col gap-2.5 sm:gap-3.5">
      <FilterCard
        activeFilterCount={(status !== 'all' ? 1 : 0) + (targetTypeFilter !== 'all' ? 1 : 0)}
        defaultOpen={Boolean(searchParams.get('status') || searchParams.get('targetType'))}
        searchSlot={
          <SearchInput
            ariaLabel={t('admin.leads.searchAria')}
            asForm
            placeholder={t('admin.leads.searchPlaceholder')}
            value={keyword}
            onChange={(nextValue) => {
              setKeyword(nextValue);
              setLeadPage(1);
            }}
            onSearch={() => {
              flushKeyword();
              setLeadPage(1);
            }}
          />
        }
      >
        <div className="grid grid-cols-2 gap-2 [&>*]:min-w-0">
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('admin.common.status')}
            <Select
              className="min-w-0"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value as typeof status);
                setLeadPage(1);
              }}
            >
              <option value="all">{t('admin.common.all')}</option>
              <option value="new">{t('admin.leads.statusNew')}</option>
              <option value="contacted">{t('admin.leads.statusContacted')}</option>
              <option value="closed">{t('admin.leads.statusClosed')}</option>
            </Select>
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('admin.leads.targetType')}
            <Select
              className="min-w-0"
              value={targetTypeFilter}
              onChange={(event) => {
                setTargetTypeFilter(event.target.value as typeof targetTypeFilter);
                setLeadPage(1);
              }}
            >
              <option value="all">{t('admin.leads.targetAll')}</option>
              <option value="album">{t('admin.leads.targetAlbum')}</option>
              <option value="product">{t('admin.leads.targetProduct')}</option>
            </Select>
          </label>
        </div>
      </FilterCard>
      {error ? (
        <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {loading ? (
        <MobileInlineLoading
          label={t('admin.leads.loading')}
          variant="list"
        />
      ) : null}
      {!loading && filteredLeads.length === 0 ? (
        <MobileInlineEmpty
          title={t('admin.leads.empty')}
        />
      ) : null}
      {!loading && filteredLeads.length > 0 ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-border border-y border-border bg-card p-0 sm:border">
          {pagedLeads.map((lead) => {
            const isFocused = focusedLeadId === lead.id;
            const targetTypeLabel =
              lead.targetType === 'album'
                ? t('admin.leads.targetAlbum')
                : t('admin.leads.targetProduct');
            const targetHref =
              lead.targetSlug && lead.targetType === 'album'
                ? appPaths.album(lead.targetSlug)
                : lead.targetSlug
                  ? appPaths.product(lead.targetSlug)
                  : null;
            return (
              <li
                className={`flex flex-col gap-3 p-3.5 ${isFocused ? 'bg-primary/5 ring-2 ring-inset ring-primary/40' : ''}`}
                data-focused={isFocused ? 'true' : undefined}
                data-lead-id={lead.id}
                key={lead.id}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <h2 className="m-0 text-sm font-semibold text-foreground">
                      {lead.name || t('admin.common.visitor')} · {targetTypeLabel}
                    </h2>
                    {lead.targetTitle ? (
                      targetHref ? (
                        <a
                          className="truncate text-xs font-medium text-primary underline underline-offset-2"
                          href={targetHref}
                          rel="noreferrer"
                          target="_blank"
                        >
                          {lead.targetTitle}
                        </a>
                      ) : (
                        <span className="truncate text-xs text-muted-foreground">
                          {lead.targetTitle}
                        </span>
                      )
                    ) : null}
                  </div>
                  <Badge className="shrink-0 whitespace-nowrap" variant={lead.status === 'new' ? 'brand' : 'secondary'}>
                    {lead.status === 'new'
                      ? t('admin.leads.statusNew')
                      : lead.status === 'contacted'
                        ? t('admin.leads.statusContacted')
                        : t('admin.leads.statusClosed')}
                  </Badge>
                </div>
                <p className="m-0 text-xs text-muted-foreground">{lead.contact}</p>
                {lead.message ? (
                  <p className="m-0 text-sm leading-relaxed text-foreground">
                    {lead.message}
                  </p>
                ) : null}
                <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                  {t('admin.common.status')}
                  <Select
                    value={lead.status}
                    onChange={(event) =>
                      void update(lead, {
                        status: event.target.value as AdminLead['status'],
                      })
                    }
                  >
                    <option value="new">{t('admin.leads.statusNew')}</option>
                    <option value="contacted">{t('admin.leads.statusContacted')}</option>
                    <option value="closed">{t('admin.leads.statusClosed')}</option>
                  </Select>
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                  {t('admin.leads.internalNote')}
                  <Textarea
                    value={notesById[lead.id] ?? ''}
                    maxLength={4000}
                    onChange={(event) =>
                      setNotesById((current) => ({
                        ...current,
                        [lead.id]: event.target.value,
                      }))
                    }
                  />
                </label>
                <div className="flex flex-wrap gap-2 border-t border-border/60 pt-2.5">
                  <Button
                    disabled={pendingLeadId === lead.id}
                    size="sm"
                    type="button"
                    onClick={() => {
                      const nextNote = notesById[lead.id] ?? '';
                      void update(lead, { note: nextNote.trim() ? nextNote : null });
                    }}
                  >
                    {t('admin.leads.saveNote')}
                  </Button>
                  <Button disabled={pendingLeadId === lead.id} size="sm" type="button" variant="ghost" onClick={() => void remove(lead)}>
                    {t('admin.common.delete')}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {!loading && filteredLeads.length > 0 ? (
        <PaginationBar {...leadPaginationProps} />
      ) : null}
    </section>
  );
}
export default AdminLeadsPage;
