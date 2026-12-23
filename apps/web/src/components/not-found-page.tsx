import { Link } from 'react-router-dom';
import { APP_ROUTES } from '@album-commerce/contracts';
import { Button } from './ui/button.js';
import { useI18n } from '../design-system.js';

/** 显式 404 页面：供已彻底下线且拒绝兜底重定向的路由直接渲染。 */
export function NotFoundPage({ homeTo = APP_ROUTES.home }: { homeTo?: string }) {
  const { t } = useI18n();
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-3 px-6 py-12 text-center">
      <p className="m-0 font-mono text-3xl font-bold text-foreground tabular-nums">
        404
      </p>
      <p className="m-0 text-sm text-muted-foreground">
        {t('common.notFound')}
      </p>
      <Button asChild size="sm" variant="outline">
        <Link to={homeTo}>{t('nav.catalogSearch')}</Link>
      </Button>
    </main>
  );
}
