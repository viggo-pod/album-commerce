import { expect, test } from '@playwright/test';

import {
  e2eAdminEmail,
  e2eAdminPassword,
  expectNoHorizontalOverflow,
  expectProductImagesLoaded,
  uploadFiles,
} from './fixtures.js';

test.describe('admin album publishing workflow', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try {
        window.localStorage.setItem(
          'ac_cookie_consent_v1',
          JSON.stringify({ essential: true, analytics: false }),
        );
      } catch {
        return;
      }
    });
  });

  test('logs in, uploads, orders, covers and publishes an album', async ({
    page,
  }, testInfo) => {
    await page.goto('/admin/login');
    await page.getByLabel('Email').fill(e2eAdminEmail);
    await page.getByLabel('Password').fill(e2eAdminPassword);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/m$/);

    await page.goto('/admin/products');
    await expectNoHorizontalOverflow(page);
    const seededProduct = page.getByRole('link', {
      name: 'Soft sage cotton pullover',
    });
    await page.getByLabel('Keyword').fill('Soft sage cotton pullover');
    await expect(seededProduct).toBeVisible();
    await page.getByLabel('Keyword').blur();
    await seededProduct.click();
    await expect(
      page.getByRole('heading', { name: 'Edit product' }),
    ).toBeVisible();
    const productImagePicker = page.getByRole('group', {
      name: 'Product images',
    });
    await expect(productImagePicker).toBeVisible();
    expect(
      await productImagePicker
        .locator('img[src*="/preview/thumbnail"]')
        .count(),
    ).toBeGreaterThan(0);
    if (testInfo.project.name === 'chromium-mobile') {
      await productImagePicker.screenshot({
        path: testInfo.outputPath('admin-product-media-picker-mobile.png'),
      });
    }
    await page.goto('/admin/products');
    await page.getByLabel('Keyword').fill('Soft sage cotton pullover');
    await expect(seededProduct).toBeVisible();
    if (testInfo.project.name === 'chromium-mobile') {
      await page.screenshot({
        path: testInfo.outputPath('admin-products-mobile.png'),
        fullPage: true,
      });
    }
    await page.getByLabel('Select all products on this page').check();
    await expect(
      page.getByRole('button', { name: /Clear selection/ }),
    ).toBeVisible();
    if (testInfo.project.name === 'chromium-mobile') {
      await page.locator('[class*="productSelection"]').screenshot({
        path: testInfo.outputPath('admin-product-bulk-actions-mobile.png'),
      });
      await page
        .locator('ul')
        .filter({ has: seededProduct })
        .screenshot({
          path: testInfo.outputPath('admin-product-selected-mobile.png'),
        });
    }
    await page.getByLabel('Keyword').fill('no-matching-product');
    await expect(
      page.getByRole('region', { name: 'No products match these filters' }),
    ).toBeVisible();
    await page.getByLabel('Keyword').fill('Soft sage cotton pullover');
    await expect(seededProduct).toBeVisible();
    await expect(page.getByText('0 product(s) selected.')).toBeVisible();
    await page.getByLabel('Select all products on this page').check();
    await page
      .locator('[class*="productSelection"]')
      .getByRole('button', { name: 'Take selected off sale' })
      .click();
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: 'Selected products taken off sale.' })
        .first(),
    ).toBeVisible();
    await expect(
      page.locator('li').filter({ has: seededProduct }),
    ).toContainText('draft');
    await page.getByLabel('Select Soft sage cotton pullover').check();
    await page
      .locator('[class*="productSelection"]')
      .getByRole('button', { name: 'Publish selected' })
      .click();
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: 'Selected products published.' })
        .first(),
    ).toBeVisible();
    await expect(
      page.locator('li').filter({ has: seededProduct }),
    ).toContainText('published');

    await page.goto('/admin/media');
    await expectNoHorizontalOverflow(page);
    const mediaSuffix = {
      'chromium-mobile': 'spring',
      'webkit-mobile': 'coastal',
    }[testInfo.project.name];
    if (!mediaSuffix) throw new Error('Unknown browser project');
    const albumFiles = uploadFiles(testInfo, 5).map((file) => ({
      ...file,
      name: file.name.replace('.png', `-${mediaSuffix}.png`),
    }));
    await page.locator('input[type="file"]').first().setInputFiles(albumFiles);
    const mediaList = page.locator('ul').first();
    for (const file of albumFiles) {
      await expect(
        mediaList
          .locator('li')
          .filter({ hasText: file.name })
          .filter({ hasText: 'ready' }),
      ).toHaveCount(1, { timeout: 60_000 });
    }
    if (testInfo.project.name === 'chromium-mobile') {
      await page.screenshot({
        path: testInfo.outputPath('media-batch-upload-mobile.png'),
      });
    }

    const title = 'Spring knit collection';
    await page.goto('/admin/albums');
    await page.getByLabel('Title').fill(title);
    const createAlbumResponse = page.waitForResponse(
      (response) =>
        response.url().includes('/api/v1/admin/albums') &&
        response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Create album' }).click();
    const createdAlbum = (await (await createAlbumResponse).json()) as {
      data: { id: string; slug: string };
    };
    await page.goto(`/admin/albums/${createdAlbum.data.id}`);
    await expectNoHorizontalOverflow(page);

    // 素材与商品改为按钮弹窗选择，确认后才写入已选顺序列表
    await expect(page.getByTestId('album-pick-products')).toBeVisible();
    await page.getByTestId('album-pick-media').click();
    const picker = page.getByTestId('album-picker-dialog');
    const checkboxes = picker.getByRole('checkbox');
    await expect(checkboxes.first()).toBeVisible();
    await expect(
      page.getByText('Content not found', { exact: true }),
    ).toHaveCount(0);
    const imageCount = await checkboxes.count();
    expect(imageCount).toBeGreaterThan(0);
    await expectNoHorizontalOverflow(page);
    await picker
      .getByRole('button', { name: `Select all images (${imageCount})` })
      .click();
    await picker.getByTestId('album-picker-confirm').click();
    await expect(picker).toBeHidden();
    const allowComments = page.getByLabel('Allow comments');
    const checkboxBox = await allowComments.boundingBox();
    expect(checkboxBox?.width).toBeLessThan(32);
    expect(checkboxBox?.height).toBeLessThan(32);
    await expect(
      page.getByRole('group', { name: 'Selected order' }).getByRole('listitem'),
    ).toHaveCount(imageCount);
    await page.getByTestId('album-pick-media').click();
    await picker.getByRole('button', { name: 'Clear image selection' }).click();
    for (const file of albumFiles) {
      await picker.getByLabel(file.name).check();
    }
    await picker.getByTestId('album-picker-confirm').click();
    await expect(picker).toBeHidden();
    if (testInfo.project.name === 'chromium-mobile') {
      await page.getByRole('group', { name: 'Selected order' }).screenshot({
        path: testInfo.outputPath('admin-album-selected-mobile.png'),
      });
    }
    await expect(
      page.getByRole('group', { name: 'Selected order' }).getByRole('listitem'),
    ).toHaveCount(albumFiles.length);
    await page
      .getByLabel('Cover image')
      .selectOption({ label: albumFiles[0]!.name });
    if (testInfo.project.name === 'chromium-mobile') {
      await page.locator('main').screenshot({
        path: testInfo.outputPath('admin-album-editor-mobile.png'),
        style: 'header { position: static !important; }',
      });
    }
    await page.getByRole('button', { name: 'Save album' }).click();
    await expect(
      page.getByText('Album saved', { exact: true }).first(),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Publish album' }).click();

    await page.goto('/admin/albums');
    const publishedRow = page
      .locator('li')
      .filter({ has: page.locator(`a[href="/albums/${createdAlbum.data.slug}"]`) });
    await expect(publishedRow).toContainText('published');
    const publicHref = await publishedRow
      .getByRole('link')
      .nth(1)
      .getAttribute('href');
    expect(publicHref).toMatch(/^\/a\//);
    await page.goto(publicHref ?? '/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
    await expectProductImagesLoaded(page);
    if (testInfo.project.name === 'chromium-mobile') {
      await page.screenshot({
        path: testInfo.outputPath('published-album-mobile.png'),
        fullPage: true,
      });
    }
    await page.goto('/admin/products');
    const archivedProductBaseName = {
      'chromium-mobile': 'Archived wool cardigan',
      'webkit-mobile': 'Archived cashmere cardigan',
    }[testInfo.project.name];
    if (!archivedProductBaseName) throw new Error('Unknown browser project');
    const archivedProductName = `${archivedProductBaseName}-${Date.now()}`;
    await page.evaluate(async (name) => {
      const createResponse = await fetch('/api/v1/admin/products', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          currency: 'AUD',
        }),
      });
      if (!createResponse.ok)
        throw new Error('Unable to create archive fixture');
      const created = (await createResponse.json()) as {
        data: { id: string };
      };
      const archiveResponse = await fetch(
        `/api/v1/admin/products/${created.data.id}/archive`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        },
      );
      if (!archiveResponse.ok)
        throw new Error('Unable to archive the product fixture');
    }, archivedProductName);
    await page.getByLabel('Keyword').fill(archivedProductName);
    const archivedProduct = page.getByRole('link', {
      name: archivedProductName,
    });
    await expect(archivedProduct).toBeVisible();
    await page.getByLabel(`Select ${archivedProductName}`).check();
    await expect(
      page
        .locator('[class*="productSelection"]')
        .getByRole('button', { name: 'Publish selected' }),
    ).toBeDisabled();
    await expect(
      page
        .locator('[class*="productSelection"]')
        .getByRole('button', { name: 'Take selected off sale' }),
    ).toBeDisabled();
  });
});
