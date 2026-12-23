import { expect, test } from '@playwright/test';

import {
  e2eAdminEmail,
  e2eAdminPassword,
  expectNoHorizontalOverflow,
} from './fixtures.js';

const adminEntryCode =
  process.env.VITE_ADMIN_ENTRY_CODE ??
  process.env.ADMIN_ENTRY_CODE ??
  'e2eAdm';

test.describe('public & admin smoke flow', () => {
  test.use({ serviceWorkers: 'block' });

  test('renders public routes, enforces robots policy, and logs into admin without errors or overflow', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];
    page.on('pageerror', (err) => {
      if (/due to access control checks\./i.test(err.message)) return;
      pageErrors.push(err.message);
    });
    page.on('response', (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    const robotsRes = await page.request.get('/robots.txt');
    expect(robotsRes.status()).toBe(200);
    expect(await robotsRes.text()).toContain('Disallow: /');

    for (const route of [
      '/',
      '/feed',
      '/favorites',
      '/settings',
      '/privacy-policy',
      '/terms-of-service',
    ]) {
      await page.goto(route, { waitUntil: 'networkidle' });
      await expect(page.locator('#root')).toBeVisible();
      await expectNoHorizontalOverflow(page);
    }

    await page.goto(`/${adminEntryCode}/login`, { waitUntil: 'networkidle' });
    await expectNoHorizontalOverflow(page);
    await page.getByLabel(/Email|邮箱/i).fill(e2eAdminEmail);
    await page.locator('input[type="password"]').first().fill(e2eAdminPassword);
    await page.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(new RegExp(`/${adminEntryCode}(?:/)?$`));
    await expect(page.locator('#root')).toBeVisible();
    await expectNoHorizontalOverflow(page);

    expect(pageErrors, `Uncaught pageerrors: ${pageErrors.join('; ')}`).toEqual(
      [],
    );
    expect(serverErrors, `5xx responses: ${serverErrors.join('; ')}`).toEqual(
      [],
    );
  });
});
