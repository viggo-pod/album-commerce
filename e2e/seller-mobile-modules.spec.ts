import { expect, test } from '@playwright/test';

import {
  e2eAdminEmail,
  e2eAdminPassword,
  expectNoHorizontalOverflow,
} from './fixtures.js';

test.describe('seller mobile module routes', () => {
  test.use({ serviceWorkers: 'block' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin/login');
    await page.getByLabel('Email').fill(e2eAdminEmail);
    await page.getByLabel('Password').fill(e2eAdminPassword);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/admin$/);
  });

  test('keeps seller modules reachable without mobile overflow', async ({
    page,
  }, testInfo) => {
    test.skip(
      !['chromium-mobile', 'webkit-mobile'].includes(testInfo.project.name),
      'Seller module layout is verified on mobile projects.',
    );

    const routes = [
      '/admin',
      '/admin/media',
      '/admin/products',
      '/admin/pricing',
      '/admin/albums',
      '/admin/leads',
      '/admin/orders',
      '/admin/analytics',
      '/admin/settings',
      '/admin/comments',
    ];

    for (const route of routes) {
      await test.step(route, async () => {
        await page.goto(route);
        if (route === '/admin') {
          await expect(
            page.getByRole('heading', { name: 'Quick actions' }),
          ).toBeVisible({ timeout: 15_000 });
        } else {
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible({
            timeout: 15_000,
          });
        }
        await expectNoHorizontalOverflow(page);
        if (route === '/admin/media') {
          const previewButton = page
            .getByRole('button', { name: 'Preview' })
            .first();
          if (await previewButton.count()) {
            await previewButton.click();
            const dialog = page.getByRole('dialog', {
              name: 'Media preview',
            });
            await expect(dialog).toBeVisible();
            const dialogBox = await dialog.boundingBox();
            expect(dialogBox?.width ?? Infinity).toBeLessThanOrEqual(
              (await page.evaluate(() => window.innerWidth)) + 1,
            );
            await page.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0);
          }
        }
        if (route === '/admin/products') {
          const actionGroup = page
            .getByRole('group', { name: /Actions for/ })
            .first();
          await expect(actionGroup).toBeVisible();
          await expect(
            actionGroup.getByRole('button', { name: 'Copy' }),
          ).toBeVisible();
          const actionBox = await actionGroup.boundingBox();
          expect(actionBox?.width ?? 0).toBeGreaterThan(0);
          expect(actionBox?.x ?? Infinity).toBeGreaterThanOrEqual(0);
          expect(
            (actionBox?.x ?? 0) + (actionBox?.width ?? 0),
          ).toBeLessThanOrEqual(
            (await page.evaluate(() => window.innerWidth)) + 1,
          );
          await page.screenshot({
            path: testInfo.outputPath('admin-products.png'),
            fullPage: true,
          });
        }
        if (route === '/admin/albums') {
          const actionGroup = page
            .getByRole('group', { name: /Actions for/ })
            .first();
          await expect(actionGroup).toBeVisible();
          await expect(
            actionGroup.getByRole('button', { name: 'Copy link' }),
          ).toBeVisible();
          const actionBox = await actionGroup.boundingBox();
          expect(actionBox?.width ?? 0).toBeGreaterThan(0);
          expect(actionBox?.x ?? Infinity).toBeGreaterThanOrEqual(0);
          expect(
            (actionBox?.x ?? 0) + (actionBox?.width ?? 0),
          ).toBeLessThanOrEqual(
            (await page.evaluate(() => window.innerWidth)) + 1,
          );
          await page.screenshot({
            path: testInfo.outputPath('admin-albums.png'),
            fullPage: true,
          });
        }
        if (route === '/admin/orders' || route === '/admin/leads') {
          if (route === '/admin/leads') {
            await expect(
              page.getByRole('region', { name: 'No inquiries' }),
            ).toBeVisible();
          }
          await page.screenshot({
            path: testInfo.outputPath(
              `${route.replaceAll('/', '-').replace(/^-/, '')}.png`,
            ),
            fullPage: true,
          });
        }
      });
    }
  });

  test('shows loading states while seller collections are loading', async ({
    page,
  }, testInfo) => {
    test.skip(
      !['chromium-mobile', 'webkit-mobile'].includes(testInfo.project.name),
      'Seller loading states are verified on mobile projects.',
    );
    await page.setExtraHTTPHeaders({ 'cache-control': 'no-cache' });

    let releaseAlbums: () => void = () => undefined;
    const albumsGate = new Promise<void>((resolve) => {
      releaseAlbums = resolve;
    });
    const albumsPath = /\/api\/v1\/admin\/albums(?:\?|$)/;
    await page.route(albumsPath, async (route) => {
      await albumsGate;
      await route.continue();
    });
    await page.goto(`/admin/albums?loading-test=${Date.now()}`);
    await expect(page.getByLabel('Loading albums…')).toBeVisible();
    releaseAlbums();
    await expect(page.getByLabel('Loading albums…')).toBeHidden();
    await page.unroute(albumsPath);

    let releaseProducts: () => void = () => undefined;
    const productsGate = new Promise<void>((resolve) => {
      releaseProducts = resolve;
    });
    const productsPath = '**/api/v1/admin/products/search**';
    await page.route(productsPath, async (route) => {
      await productsGate;
      await route.continue();
    });
    await page.goto('/admin/products');
    await expect(page.getByLabel('Loading products…')).toBeVisible();
    releaseProducts();
    await expect(page.getByLabel('Loading products…')).toBeHidden();
    await page.unroute(productsPath);

    let releaseMedia: () => void = () => undefined;
    const mediaGate = new Promise<void>((resolve) => {
      releaseMedia = resolve;
    });
    const mediaPath = '**/api/v1/admin/media**';
    await page.route(mediaPath, async (route) => {
      await mediaGate;
      await route.continue();
    });
    await page.goto('/admin/media');
    await expect(page.getByLabel('Loading media…')).toBeVisible();
    releaseMedia();
    await expect(page.getByLabel('Loading media…')).toBeHidden();
    await page.unroute(mediaPath);

    let releasePricing: () => void = () => undefined;
    const pricingGate = new Promise<void>((resolve) => {
      releasePricing = resolve;
    });
    const pricingPath = '**/api/v1/admin/pricing-groups**';
    await page.route(pricingPath, async (route) => {
      await pricingGate;
      await route.continue();
    });
    await page.goto('/admin/pricing');
    await expect(page.getByLabel('Loading pricing…')).toBeVisible();
    releasePricing();
    await expect(page.getByLabel('Loading pricing…')).toBeHidden();
    await page.unroute(pricingPath);
  });

  test('keeps catalog import preview scrollable on mobile', async ({
    page,
  }, testInfo) => {
    test.skip(
      !['chromium-mobile', 'webkit-mobile'].includes(testInfo.project.name),
      'Catalog import preview is verified on mobile projects.',
    );
    await page.route('**/api/v1/admin/catalog-imports/preview', (route) =>
      route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            importId: 'mobile-catalog-import',
            sourceName: 'catalog.csv',
            columns: ['Name', 'SKU', 'Price', 'Currency', 'Description'],
            rows: [
              {
                Name: 'Mobile preview product',
                SKU: 'MOBILE-PREVIEW',
                Price: '12.99',
                Currency: 'AUD',
                Description: 'A long enough preview value to test scrolling',
              },
            ],
            rowCount: 1,
            suggestedMapping: {
              name: 'Name',
              sku: 'SKU',
              priceAmount: 'Price',
              currency: 'Currency',
              description: 'Description',
            },
          },
        }),
      }),
    );
    await page.goto('/admin/products?catalog-import-mobile-test=1');
    const disclosure = page
      .locator('details')
      .filter({ hasText: 'Import catalog from Excel' });
    await disclosure.locator('summary').click();
    const section = page.getByRole('region', {
      name: 'Excel catalog import',
    });
    await section.getByLabel('Choose Excel file').setInputFiles({
      name: 'catalog.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Name,SKU\nMobile preview product,MOBILE-PREVIEW'),
    });
    const preview = page.getByRole('region', {
      name: 'Spreadsheet preview',
    });
    await expect(preview).toBeVisible();
    await expectNoHorizontalOverflow(page);
    const previewBox = await preview.boundingBox();
    expect(previewBox?.width ?? Infinity).toBeLessThanOrEqual(
      (await page.evaluate(() => window.innerWidth)) + 1,
    );
    await page.screenshot({
      path: testInfo.outputPath('admin-catalog-import.png'),
      fullPage: true,
    });
  });

  test('keeps private share controls readable on mobile', async ({
    page,
  }, testInfo) => {
    test.skip(
      !['chromium-mobile', 'webkit-mobile'].includes(testInfo.project.name),
      'Seller share controls are verified on mobile projects.',
    );
    await page.goto('/admin/albums');
    const privateShareBtn = page
      .getByRole('button', { name: /Private share|私密分享/i })
      .filter({ hasNot: page.locator('[disabled]') })
      .first();
    if (await privateShareBtn.count()) {
      await privateShareBtn.click();
      const shareDialog = page.getByTestId('private-share-dialog');
      await expect(shareDialog).toBeVisible();
      await expect(
        shareDialog.getByRole('button', { name: /Create one-time link|生成一次性分享链接/i }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await page.screenshot({
        path: testInfo.outputPath('admin-private-share.png'),
        fullPage: true,
      });
    }
  });

});
