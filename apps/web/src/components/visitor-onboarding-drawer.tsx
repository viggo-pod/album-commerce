import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button.js';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer.js';
import { Input } from '@/components/ui/input.js';
import { showToast } from '@/components/ui/toast.js';
import { useI18n } from '../design-system.js';
import {
  buildSafeOnboardingSyncPayload,
  resolveOnboardingSubmitState,
} from '../lib/input-helpers.js';
import { publicApiGateway } from '../lib/public-api-gateway.js';
import {
  backupSocialHandle,
  generateDefaultVisitorName,
  saveVisitorOnboardingProfile,
} from '../lib/visitor-profile.js';

export function VisitorOnboardingDrawer({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (nextOpen: boolean) => void;
}) {
  const { t } = useI18n();
  const [displayName, setDisplayName] = useState(() => generateDefaultVisitorName());
  const [contact, setContact] = useState('');
  const [contactError, setContactError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submittedRef = useRef(false);
  const contactErrorId = useId();

  useEffect(() => {
    if (open) {
      submittedRef.current = false;
      setContactError(null);
    }
  }, [open]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const resolved = resolveOnboardingSubmitState({ displayName, contact });
    if (!resolved.ok) {
      setContactError(t('onboarding.invalidContact'));
      return;
    }
    setContactError(null);
    submitProfile(resolved.displayName, resolved.contact);
  }

  function syncProfileToBackend(saved: { displayName: string; contact?: string }) {
    const payload = buildSafeOnboardingSyncPayload(saved);
    void publicApiGateway
      .getSocialMe<{ profile: { handle: string }; backupToken?: string }>()
      .then((meRes) => {
        if (meRes.backupToken) {
          void backupSocialHandle(meRes.backupToken);
        }
        return publicApiGateway.updateSocialMe(payload);
      })
      .catch(() => undefined);
  }

  function submitProfile(nextDisplayName: string, nextContact?: string) {
    setSaving(true);
    submittedRef.current = true;
    const saved = saveVisitorOnboardingProfile(nextDisplayName, nextContact);
    syncProfileToBackend(saved);
    setSaving(false);
    showToast(t('onboarding.savedToast', { name: saved.displayName }));
    onOpenChange(false);
  }

  return (
    <Drawer
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submittedRef.current) {
          const safePayload = buildSafeOnboardingSyncPayload({
            displayName,
            contact,
          });
          const saved = saveVisitorOnboardingProfile(
            safePayload.displayName,
            safePayload.socialLinks?.[0]?.handleOrUrl,
          );
          syncProfileToBackend(saved);
        }
        onOpenChange(nextOpen);
      }}
    >
      <DrawerContent data-testid="visitor-onboarding-drawer">
        <DrawerHeader>
          <DrawerTitle>{t('onboarding.title')}</DrawerTitle>
          <DrawerDescription>{t('onboarding.description')}</DrawerDescription>
        </DrawerHeader>
        <form className="grid flex-1 gap-4 overflow-y-auto px-4 py-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]" onSubmit={(e) => void handleSubmit(e)}>
          <div className="grid gap-1.5">
            <label
              className="text-xs font-medium text-foreground"
              htmlFor="visitor-onboarding-name"
            >
              {t('onboarding.nameLabel')}
            </label>
            <div className="flex items-center gap-2">
              <Input
                autoComplete="nickname"
                id="visitor-onboarding-name"
                maxLength={40}
                placeholder={t('onboarding.namePlaceholder')}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
              <Button
                aria-label={t('onboarding.regenerateName')}
                className="shrink-0"
                size="icon"
                title={t('onboarding.regenerateName')}
                type="button"
                variant="outline"
                onClick={() => setDisplayName(generateDefaultVisitorName())}
              >
                <RefreshCw className="size-4" />
              </Button>
            </div>
          </div>
          <div className="grid gap-1.5">
            <label
              className="text-xs font-medium text-foreground"
              htmlFor="visitor-onboarding-contact"
            >
              {t('onboarding.contactLabel')}
            </label>
            <Input
              aria-describedby={contactError ? contactErrorId : undefined}
              aria-invalid={contactError ? true : undefined}
              autoCapitalize="none"
              autoCorrect="off"
              id="visitor-onboarding-contact"
              maxLength={120}
              placeholder={t('onboarding.contactPlaceholder')}
              spellCheck={false}
              value={contact}
              onChange={(e) => {
                setContact(e.target.value);
                if (contactError) setContactError(null);
              }}
            />
            {contactError ? (
              <p className="m-0 text-xs text-destructive" id={contactErrorId} role="alert">
                {contactError}
              </p>
            ) : null}
          </div>
          <div className="pt-1">
            <Button className="w-full" disabled={saving} type="submit">
              {t('onboarding.save')}
            </Button>
          </div>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
