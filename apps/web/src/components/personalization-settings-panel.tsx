import { type ReactNode, useState } from 'react';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import type { LocalizedTextMap } from '@album-commerce/contracts';
import { useI18n } from '../design-system.js';
import { GeneralPreferencesSection } from './general-preferences-section.js';

export interface PersonalizationSettingsPanelProps {
  defaultOpen?: boolean;
  showPushPreferences?: boolean;
  onSavePosterCopy?: (payload: {
    subtitle: LocalizedTextMap | null;
    footerText: LocalizedTextMap | null;
  }) => Promise<void>;
  onTranslatePosterCopy?: (payload: {
    sourceLocale: 'zh-CN' | 'en-US';
    targetLocale: 'zh-CN' | 'en-US';
    subtitle: string | null;
    footerText: string | null;
    signal?: AbortSignal;
  }) => Promise<{
    targetLocale: 'zh-CN' | 'en-US';
    subtitle: string | null;
    footerText: string | null;
  }>;
  onRefreshPosterCopy?: () => Promise<void>;
  children?: ReactNode;
}

/** 用户端与商家端共用的「个性化设置」公共模板组件（默认不展示访客上新推送开关，仅传入持久化回调时开放海报文案编辑）。 */
export function PersonalizationSettingsPanel({
  defaultOpen = false,
  showPushPreferences = false,
  onSavePosterCopy,
  onTranslatePosterCopy,
  onRefreshPosterCopy,
  children,
}: PersonalizationSettingsPanelProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section
      aria-label={t('settings.personalizationTitle')}
      className="border-y border-border bg-card sm:border"
      data-testid="personalization-settings-panel"
    >
      <button
        aria-expanded={open}
        className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 border-0 bg-transparent px-4 py-2.5 text-left shadow-none transition-colors hover:bg-muted/40"
        data-slot="panel-toggle"
        data-testid="personalization-panel-toggle"
        type="button"
        onClick={() => setOpen((current) => !current)}
      >
        <span className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
          <SlidersHorizontal className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{t('settings.personalizationTitle')}</span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open ? (
        <div className="divide-y divide-border border-t border-border">
          <GeneralPreferencesSection
            embedded
            showPushPreferences={showPushPreferences}
            onRefreshPosterCopy={onRefreshPosterCopy}
            onSavePosterCopy={onSavePosterCopy}
            onTranslatePosterCopy={onTranslatePosterCopy}
          />
          {children}
        </div>
      ) : null}
    </section>
  );
}
