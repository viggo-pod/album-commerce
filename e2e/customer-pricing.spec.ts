import { expect, test } from '@playwright/test';

import {
  e2eAdminEmail,
  e2eAdminPassword,
  expectNoHorizontalOverflow,
  expectProductImagesLoaded,
} from './fixtures.js';

const ADMIN_ENTRY = process.env.VITE_ADMIN_ENTRY_CODE ?? 'admin';

test('private share pricing resolves group tiers, validity, MOQ and mixed batches', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.goto(`/${ADMIN_ENTRY}/login`);
  await page.getByLabel('Email').fill(e2eAdminEmail);
  await page.locator('input[type="password"]').fill(e2eAdminPassword);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY}(?:/m)?$`));

  const suffix = Date.now().toString().slice(-6);
  const setup = await page.evaluate(
    async ({ suffix }) => {
      async function call<T>(path: string, method = 'GET', body?: unknown) {
        const response = await fetch(path, {
          method,
          headers: { 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return {
          status: response.status,
          body: (await response.json()) as {
            data?: T;
            error?: { message?: string };
          },
        };
      }
      function must<T>(
        result: {
          status: number;
          body: { data?: T; error?: { message?: string } };
        },
        status: number,
      ): T {
        if (result.status !== status || result.body.data === undefined) {
          throw new Error(
            result.body.error?.message ??
              `Expected ${status}, got ${result.status}`,
          );
        }
        return result.body.data;
      }
      const groupA = must(
        await call<{ id: string }>('/api/v1/admin/pricing-groups', 'POST', {
          name: `Wholesale customers ${suffix}`,
        }),
        201,
      );
      const groupB = must(
        await call<{ id: string }>('/api/v1/admin/pricing-groups', 'POST', {
          name: `Retail customers ${suffix}`,
        }),
        201,
      );
      const product = must(
        await call<{ id: string; slug: string }>(
          '/api/v1/admin/products',
          'POST',
          {
            name: 'Sage knit pullover',
            slug: `sage-knit-pullover-${suffix}`,
            description: 'Soft cotton knit with a clean crew neckline.',
            mediaIds: ['00000000-0000-4000-8000-000000000020'],
            coverMediaId: '00000000-0000-4000-8000-000000000020',
            priceAmount: 1500,
            currency: 'USD',
            minOrderQuantity: 5,
            variants: [
              {
                name: 'Red',
                sku: `S903-R-${suffix}`,
                priceAmount: 1000,
                currency: 'USD',
                minOrderQuantity: 5,
                mixBatchRule: 'assortment',
              },
              {
                name: 'Blue',
                sku: `S903-B-${suffix}`,
                priceAmount: 1200,
                currency: 'USD',
                minOrderQuantity: 5,
                mixBatchRule: 'assortment',
              },
            ],
          },
        ),
        201,
      );
      const details = must(
        await call<{ variants: Array<{ id: string; name: string }> }>(
          `/api/v1/admin/products/${product.id}`,
        ),
        200,
      );
      const red = details.variants.find((variant) => variant.name === 'Red');
      const blue = details.variants.find((variant) => variant.name === 'Blue');
      if (!red || !blue) throw new Error('Variants were not created');
      must(
        await call(`/api/v1/admin/products/${product.id}/publish`, 'POST', {}),
        200,
      );
      const starts = new Date(Date.now() - 60_000).toISOString();
      const ends = new Date(Date.now() + 60 * 60_000).toISOString();
      const addRule = (groupId: string, data: Record<string, unknown>) =>
        call(`/api/v1/admin/pricing-groups/${groupId}/rules`, 'POST', {
          productId: product.id,
          currency: 'USD',
          validFrom: starts,
          validUntil: ends,
          ...data,
        });
      must(await addRule(groupA.id, { minQuantity: 1, priceAmount: 900 }), 201);
      must(
        await addRule(groupA.id, { minQuantity: 10, priceAmount: 700 }),
        201,
      );
      must(
        await addRule(groupA.id, {
          variantId: red.id,
          minQuantity: 4,
          priceAmount: 800,
        }),
        201,
      );
      must(
        await addRule(groupB.id, { minQuantity: 1, priceAmount: 2000 }),
        201,
      );
      const overlap = await addRule(groupA.id, {
        minQuantity: 1,
        priceAmount: 600,
      });
      if (overlap.status !== 409)
        throw new Error(
          `Expected overlapping rule to return 409, got ${overlap.status}`,
        );

      const adminQuote = await call<{
        items: Array<{ unitPriceAmount: number }>;
      }>('/api/v1/admin/pricing/preview', 'POST', {
        pricingGroupId: groupA.id,
        items: [
          { productId: product.id, variantId: red.id, quantity: 4 },
          { productId: product.id, variantId: blue.id, quantity: 1 },
        ],
      });
      if (
        adminQuote.status !== 200 ||
        adminQuote.body.data?.items
          .map((item) => item.unitPriceAmount)
          .join(',') !== '800,900'
      ) {
        throw new Error(
          'Administrator pricing preview returned unexpected prices',
        );
      }
      const adminBelowMinimum = await call(
        '/api/v1/admin/pricing/preview',
        'POST',
        {
          pricingGroupId: groupA.id,
          items: [{ productId: product.id, variantId: red.id, quantity: 2 }],
        },
      );
      if (adminBelowMinimum.status !== 422) {
        throw new Error(
          `Expected administrator MOQ rejection 422, got ${adminBelowMinimum.status}`,
        );
      }

      const album = must(
        await call<{ id: string; slug: string }>(
          '/api/v1/admin/albums',
          'POST',
          {
            title: 'Spring wholesale collection',
            slug: `spring-wholesale-${suffix}`,
            visibility: 'private',
          },
        ),
        201,
      );
      must(
        await call(`/api/v1/admin/albums/${album.id}/items`, 'PUT', [
          { itemType: 'product', productId: product.id, sortOrder: 0 },
        ]),
        200,
      );
      must(
        await call(`/api/v1/admin/albums/${album.id}/publish`, 'POST', {}),
        200,
      );
      const expiry = new Date(Date.now() + 60 * 60_000).toISOString();
      const shareA = must(
        await call<{ url: string; pricingGroupId: string }>(
          `/api/v1/admin/albums/${album.id}/share-links`,
          'POST',
          { expiresAt: expiry, pricingGroupId: groupA.id },
        ),
        201,
      );
      const shareB = must(
        await call<{ url: string; pricingGroupId: string }>(
          `/api/v1/admin/albums/${album.id}/share-links`,
          'POST',
          { expiresAt: expiry, pricingGroupId: groupB.id },
        ),
        201,
      );
      const publicAlbum = must(
        await call<{ id: string; slug: string }>(
          '/api/v1/admin/albums',
          'POST',
          {
            title: 'Spring collection',
            slug: `spring-collection-${suffix}`,
            visibility: 'public',
          },
        ),
        201,
      );
      must(
        await call(`/api/v1/admin/albums/${publicAlbum.id}/items`, 'PUT', [
          { itemType: 'product', productId: product.id, sortOrder: 0 },
        ]),
        200,
      );
      must(
        await call(
          `/api/v1/admin/albums/${publicAlbum.id}/publish`,
          'POST',
          {},
        ),
        200,
      );
      return {
        albumSlug: album.slug,
        publicAlbumSlug: publicAlbum.slug,
        groupAId: groupA.id,
        productId: product.id,
        redId: red.id,
        blueId: blue.id,
        shareA: shareA.url,
        shareB: shareB.url,
      };
    },
    { suffix },
  );

  await page.goto(`/${ADMIN_ENTRY}/pricing`);
  await page
    .getByRole('combobox', { name: 'Pricing group' })
    .selectOption(setup.groupAId);
  await page
    .getByRole('combobox', { name: 'Product', exact: true })
    .selectOption(setup.productId);
  await page
    .getByRole('combobox', { name: 'Variant (optional)' })
    .selectOption(setup.redId);
  await page.getByTestId('pricing-open-preview').click();
  const previewDialog = page.getByTestId('pricing-preview-dialog');
  await expect(previewDialog).toBeVisible();
  await previewDialog
    .getByRole('spinbutton', { name: 'Quantity', exact: true })
    .fill('5');
  await previewDialog.getByRole('button', { name: 'Preview price' }).click();
  await expect(previewDialog.locator('output')).toContainText('$8.00 each');
  await previewDialog.getByRole('button', { name: 'Close' }).first().click();

  const customerA = await browser.newContext({
    baseURL: page.url().split('/').slice(0, 3).join('/'),
    viewport: { width: 390, height: 844 },
  });
  const customerPage = await customerA.newPage();
  await customerPage.goto(
    new URL(setup.shareA).pathname + new URL(setup.shareA).hash,
  );
  await customerPage.getByRole('button', { name: 'Open album' }).click();
  await expect(customerPage).toHaveURL(new RegExp(`/albums/${setup.albumSlug}$`));
  await customerPage.getByRole('button', { name: 'Preview price' }).click();
  await expect(customerPage.getByRole('status')).toContainText('$9.00 each');
  await expectProductImagesLoaded(customerPage);
  await expectNoHorizontalOverflow(customerPage);
  await customerPage.screenshot({
    path: testInfo.outputPath('customer-pricing-mobile.png'),
    fullPage: true,
  });
  const quoteA = await customerPage.evaluate(
    async ({ albumSlug, productId, redId, blueId }) => {
      const response = await fetch('/api/v1/public/pricing/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          albumSlug,
          items: [
            { productId, variantId: redId, quantity: 3 },
            { productId, variantId: blueId, quantity: 2 },
          ],
        }),
      });
      return { status: response.status, body: await response.json() };
    },
    setup,
  );
  expect(quoteA.status).toBe(200);
  expect(
    quoteA.body.data.items.map(
      (item: { unitPriceAmount: number }) => item.unitPriceAmount,
    ),
  ).toEqual([900, 900]);
  const variantTier = await customerPage.evaluate(
    async ({ albumSlug, productId, redId, blueId }) => {
      const response = await fetch('/api/v1/public/pricing/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          albumSlug,
          items: [
            { productId, variantId: redId, quantity: 4 },
            { productId, variantId: blueId, quantity: 1 },
          ],
        }),
      });
      return { status: response.status, body: await response.json() };
    },
    setup,
  );
  expect(variantTier.status).toBe(200);
  expect(
    variantTier.body.data.items.map(
      (item: { unitPriceAmount: number }) => item.unitPriceAmount,
    ),
  ).toEqual([800, 900]);
  const belowMinimum = await customerPage.request.post(
    '/api/v1/public/pricing/preview',
    {
      data: {
        albumSlug: setup.albumSlug,
        items: [
          { productId: setup.productId, variantId: setup.redId, quantity: 2 },
        ],
      },
    },
  );
  expect(belowMinimum.status()).toBe(422);
  const otherGroupAttempt = await customerPage.request.post(
    '/api/v1/public/pricing/preview',
    {
      data: {
        albumSlug: setup.albumSlug,
        pricingGroupId: '00000000-0000-4000-8000-000000000001',
        items: [{ productId: setup.productId, quantity: 5 }],
      },
    },
  );
  expect(otherGroupAttempt.status()).toBe(400);

  const customerB = await browser.newContext({
    baseURL: page.url().split('/').slice(0, 3).join('/'),
  });
  const customerBPage = await customerB.newPage();
  await customerBPage.goto(
    new URL(setup.shareB).pathname + new URL(setup.shareB).hash,
  );
  await customerBPage.getByRole('button', { name: 'Open album' }).click();
  const quoteB = await customerBPage.evaluate(
    async ({ albumSlug, productId }) => {
      const response = await fetch('/api/v1/public/pricing/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          albumSlug,
          items: [{ productId, quantity: 5 }],
        }),
      });
      return { status: response.status, body: await response.json() };
    },
    setup,
  );
  expect(quoteB.status).toBe(200);
  expect(quoteB.body.data.items[0].unitPriceAmount).toBe(2000);

  const anonymous = await browser.newContext({
    baseURL: page.url().split('/').slice(0, 3).join('/'),
  });
  const publicAttempt = await anonymous.request.post(
    '/api/v1/public/pricing/preview',
    {
      data: {
        albumSlug: setup.albumSlug,
        items: [{ productId: setup.productId, quantity: 5 }],
      },
    },
  );
  expect(publicAttempt.status()).toBe(404);
  const publicQuote = await anonymous.request.post(
    '/api/v1/public/pricing/preview',
    {
      data: {
        albumSlug: setup.publicAlbumSlug,
        items: [
          { productId: setup.productId, variantId: setup.redId, quantity: 5 },
          { productId: setup.productId, variantId: setup.blueId, quantity: 5 },
        ],
      },
    },
  );
  expect(publicQuote.status()).toBe(200);
  expect(
    (await publicQuote.json()).data.items.map(
      (item: { unitPriceAmount: number }) => item.unitPriceAmount,
    ),
  ).toEqual([1000, 1200]);
  await customerA.close();
  await customerB.close();
  await anonymous.close();
});
