import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { APP_ROUTES, appPaths, withShareEntry } from '@album-commerce/contracts';
import { Button } from '@/components/ui/button.js';
import { Card } from '@/components/ui/card.js';
import { PasswordInput } from '@/components/password-input.js';
import { publicApiGateway } from '@/lib/public-api-gateway.js';
import { useI18n, usePublicSettings } from '@/design-system.js';

export function PrivateShareAccessPage() {
  const navigate = useNavigate();
  const { id: routeToken = '' } = useParams();
  const { t } = useI18n();
  const { storeName, storeLogoUrl } = usePublicSettings();
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const token = routeToken || window.location.hash.slice(1);

  async function access(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setMessage(null);
    setSubmitting(true);
    try {
      const result = await publicApiGateway.post<{ slug: string }>(
        publicApiGateway.paths.public.shareLinkAccess,
        { token, password: password || undefined },
      );
      navigate(withShareEntry(appPaths.album(result.slug)), { replace: true });
    } catch {
      setMessage(t('share.accessFailed'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="@container mx-auto flex min-h-[calc(100dvh-3rem)] max-w-md flex-col justify-center gap-4 px-3 py-6">
      {storeName ? (
        <div className="flex items-center justify-center gap-2 text-sm font-medium text-foreground">
          {storeLogoUrl ? (
            <img
              alt=""
              className="size-6 rounded-[var(--ac-panel-radius)] object-cover"
              src={storeLogoUrl}
            />
          ) : null}
          <span>{storeName}</span>
        </div>
      ) : null}
      <Card
        aria-labelledby="private-share-heading"
        className="flex flex-col gap-4 p-5"
        role="region"
      >
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex size-11 items-center justify-center rounded-full bg-muted text-primary">
            <Lock aria-hidden="true" className="size-5" />
          </div>
          <h1
            className="m-0 text-base font-semibold text-foreground"
            id="private-share-heading"
          >
            {t('share.accessTitle')}
          </h1>
          <p className="m-0 text-xs text-muted-foreground">
            {t('share.protectedHint')}
          </p>
        </div>
        {token ? (
          <form className="flex flex-col gap-3.5" onSubmit={access}>
            <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              {t('share.passwordOptional')}
              <PasswordInput
                autoComplete="current-password"
                className="min-h-11"
                maxLength={200}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {message ? (
              <p
                className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive"
                role="alert"
              >
                {message}
              </p>
            ) : null}
            <Button
              className="min-h-11 w-full"
              disabled={submitting}
              type="submit"
            >
              {submitting ? t('share.opening') : t('share.openAlbum')}
            </Button>
          </form>
        ) : (
          <div className="flex flex-col items-center gap-3 text-center">
            <p className="m-0 text-xs text-muted-foreground" role="status">
              {t('share.accessFailed')}
            </p>
            <Button asChild size="sm" variant="outline">
              <Link to={APP_ROUTES.home}>{t('common.backToStore')}</Link>
            </Button>
          </div>
        )}
      </Card>
    </main>
  );
}
export default PrivateShareAccessPage;
