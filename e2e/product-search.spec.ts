import { expect, test } from '@playwright/test';

import {
  e2eAdminEmail,
  e2eAdminPassword,
  expectNoHorizontalOverflow,
  expectProductImagesLoaded,
} from './fixtures.js';

test('filters and paginates private and public product search safely', async ({
  page,
}, testInfo) => {
  await page.goto('/admin/login');
  await page.getByLabel('Email').fill(e2eAdminEmail);
  await page.getByLabel('Password').fill(e2eAdminPassword);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/m$/);

  const suffix = Date.now().toString().slice(-6);
  const result = await page.evaluate(
    async ({ suffix }) => {
      async function call(path: string, init?: RequestInit) {
        const response = await fetch(path, {
          ...init,
          headers: {
            'content-type': 'application/json',
            ...(init?.headers ?? {}),
          },
        });
        return { status: response.status, body: await response.json() } as {
          status: number;
          body: {
            data?: Record<string, unknown>;
            error?: { message?: string };
          };
        };
      }

      const categories = await call('/api/v1/admin/categories');
      const categoryData =
        (
          categories.body.data as Array<{
            id: string;
            name: string;
            slug: string;
          }>
        ).find((item) => item.name === 'Knitwear') ??
        ((
          await call('/api/v1/admin/categories', {
            method: 'POST',
            body: JSON.stringify({ name: 'Knitwear' }),
          })
        ).body.data as { id: string; slug: string });
      const categoryId = categoryData.id;
      const categorySlug = categoryData.slug;
      const privateCategory = await call('/api/v1/admin/categories', {
        method: 'POST',
        body: JSON.stringify({ name: `Draft only ${suffix}` }),
      });
      const privateCategoryData = privateCategory.body.data as { id: string };
      const product = await call('/api/v1/admin/products', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Ribbed cotton pullover',
          slug: `sage-pullover-${suffix}`,
          summary: 'A soft cotton layer in a muted sage shade.',
          description:
            'A comfortable everyday knit with a clean crew neckline.',
          itemNumber: `KNIT-${suffix}`,
          priceAmount: 1299,
          currency: 'AUD',
          sku: `KNIT-SAGE-${suffix}`,
          mediaIds: ['00000000-0000-4000-8000-000000000020'],
          coverMediaId: '00000000-0000-4000-8000-000000000020',
          categoryIds: [categoryId],
        }),
      });
      const draft = await call('/api/v1/admin/products', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Sage knit sample',
          slug: `sage-knit-sample-${suffix}`,
          itemNumber: `SAMPLE-${suffix}`,
          currency: 'AUD',
          sku: `SAMPLE-${suffix}`,
          categoryIds: [categoryId, privateCategoryData.id],
        }),
      });
      const productData = product.body.data as { id: string; slug: string };
      const draftData = draft.body.data as { id: string };
      const productId = productData.id;
      const album = await call('/api/v1/admin/albums', {
        method: 'POST',
        body: JSON.stringify({
          title: 'Knitwear collection',
          slug: `knitwear-collection-${suffix}`,
          visibility: 'public',
        }),
      });
      const albumData = album.body.data as { id: string };
      const albumId = albumData.id;
      await call(`/api/v1/admin/albums/${albumId}/items`, {
        method: 'PUT',
        body: JSON.stringify([
          { itemType: 'product', productId, sortOrder: 0 },
        ]),
      });
      await call(`/api/v1/admin/products/${productId}/publish`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await call(`/api/v1/admin/albums/${albumId}/publish`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const createdFrom = new Date(Date.now() - 60_000).toISOString();
      const adminSearch = await call(
        `/api/v1/admin/products/search?itemNumber=KNIT-${suffix}&category=${categoryId}&createdFrom=${encodeURIComponent(createdFrom)}&sort=name&direction=asc&page=1&pageSize=10`,
      );
      const adminEmpty = await call(
        `/api/v1/admin/products/search?q=does-not-exist-${suffix}&page=1&pageSize=10`,
      );
      const publicSearch = await call(
        `/api/v1/public/products?itemNumber=KNIT-${suffix}&category=${categoryId}&page=1&pageSize=10`,
      );
      const publicSearchBySlug = await call(
        `/api/v1/public/products?itemNumber=KNIT-${suffix}&category=${encodeURIComponent(categorySlug)}&page=1&pageSize=10`,
      );
      const privateOnlyCategory = await call('/api/v1/admin/categories', {
        method: 'POST',
        body: JSON.stringify({ name: `Private album only ${suffix}` }),
      });
      const privateOnlyCategoryData = privateOnlyCategory.body.data as {
        id: string;
        name: string;
      };
      const privateOnlyProduct = await call('/api/v1/admin/products', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Private album pullover',
          slug: `private-album-pullover-${suffix}`,
          itemNumber: `PRIVATE-${suffix}`,
          priceAmount: 1299,
          currency: 'AUD',
          sku: `PRIVATE-${suffix}`,
          mediaIds: ['00000000-0000-4000-8000-000000000020'],
          coverMediaId: '00000000-0000-4000-8000-000000000020',
          categoryIds: [privateOnlyCategoryData.id],
        }),
      });
      const privateOnlyProductData = privateOnlyProduct.body.data as {
        id: string;
      };
      const privateAlbum = await call('/api/v1/admin/albums', {
        method: 'POST',
        body: JSON.stringify({
          title: `Private collection ${suffix}`,
          slug: `private-collection-${suffix}`,
          visibility: 'private',
        }),
      });
      const privateAlbumData = privateAlbum.body.data as { id: string };
      await call(`/api/v1/admin/albums/${privateAlbumData.id}/items`, {
        method: 'PUT',
        body: JSON.stringify([
          {
            itemType: 'product',
            productId: privateOnlyProductData.id,
            sortOrder: 0,
          },
        ]),
      });
      await call(
        `/api/v1/admin/products/${privateOnlyProductData.id}/publish`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      await call(`/api/v1/admin/albums/${privateAlbumData.id}/publish`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const privatePublicSearch = await call(
        `/api/v1/public/products?itemNumber=PRIVATE-${suffix}&page=1&pageSize=10`,
      );
      const publicCategories = await call('/api/v1/public/categories');
      const adminData = adminSearch.body.data as {
        items: Array<{ id: string }>;
        meta: Record<string, unknown>;
      };
      const emptyData = adminEmpty.body.data as { items: Array<unknown> };
      const publicData = publicSearch.body.data as {
        items: Array<{ id: string }>;
      };
      const publicSlugData = publicSearchBySlug.body.data as {
        items: Array<{ id: string }>;
      };
      const privatePublicData = privatePublicSearch.body.data as {
        items: Array<{ id: string }>;
      };
      return {
        categoryStatus: categories.status,
        productStatus: product.status,
        draftStatus: draft.status,
        adminStatus: adminSearch.status,
        adminItems: adminData.items,
        adminMeta: adminData.meta,
        emptyItems: emptyData.items,
        publicStatus: publicSearch.status,
        publicItems: publicData.items,
        publicSlugStatus: publicSearchBySlug.status,
        publicSlugItems: publicSlugData.items,
        privatePublicStatus: privatePublicSearch.status,
        privatePublicItems: privatePublicData.items,
        privateOnlyCategoryName: privateOnlyCategoryData.name,
        publicCategories: publicCategories.body.data as Array<{
          name: string;
          slug: string;
        }>,
        productSlug: productData.slug,
        privateVisible: publicData.items.some(
          (item) => item.id === draftData.id,
        ),
      };
    },
    { suffix },
  );

  expect(result.categoryStatus).toBe(200);
  expect(result.productStatus).toBe(201);
  expect(result.draftStatus).toBe(201);
  expect(result.adminStatus).toBe(200);
  expect(result.adminItems).toHaveLength(1);
  expect(result.adminMeta).toMatchObject({
    page: 1,
    pageSize: 10,
    total: 1,
    hasNext: false,
  });
  expect(result.emptyItems).toHaveLength(0);
  expect(result.publicStatus).toBe(200);
  expect(result.publicItems).toHaveLength(1);
  expect(result.publicSlugStatus).toBe(200);
  expect(result.publicSlugItems).toHaveLength(1);
  expect(result.privatePublicStatus).toBe(200);
  expect(result.privatePublicItems).toHaveLength(0);
  expect(result.privateVisible).toBe(false);
  expect(result.publicCategories).toContainEqual(
    expect.objectContaining({
      name: 'Knitwear',
      slug: 'knitwear',
    }),
  );
  expect(
    result.publicCategories.some((item) => item.name.startsWith('Draft only')),
  ).toBe(false);
  expect(
    result.publicCategories.some(
      (item) => item.name === result.privateOnlyCategoryName,
    ),
  ).toBe(false);

  await page.goto('/catalog');
  await page.getByLabel('Keyword').fill('Ribbed cotton pullover');
  await expect(
    page.locator(`a[href="/products/${result.productSlug}"]`).first(),
  ).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Category' }),
  ).toContainText('Knitwear');
  await expect(page.getByRole('button', { name: 'Knitwear' })).toBeVisible();
  await page.getByRole('button', { name: 'Knitwear' }).click();
  await expect(
    page.locator(`a[href="/products/${result.productSlug}"]`).first(),
  ).toBeVisible();
  await expectProductImagesLoaded(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalOverflow(page);
  await page.screenshot({
    path: testInfo.outputPath('public-product-search-mobile.png'),
    fullPage: true,
  });
  await page.getByText('More filters and sorting').click();
  await page.getByRole('button', { name: 'Save filter' }).click();
  await expect(
    page.getByRole('button', { name: /Ribbed cotton pullover/ }),
  ).toBeVisible();
  await page.getByLabel('Keyword').fill('no-public-product-result');
  await expect(
    page.getByText('No public products match these filters.'),
  ).toBeVisible();
});
