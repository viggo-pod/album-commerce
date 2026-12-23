import { expect, test } from '@playwright/test';

import {
  e2eAdminEmail,
  e2eAdminPassword,
  expectNoHorizontalOverflow,
} from './fixtures.js';

test('renders the seller mobile shell with a centered publish action', async ({
  page,
}, testInfo) => {
  await page.goto('/admin/login');
  await page.getByLabel('Email').fill(e2eAdminEmail);
  await page.getByLabel('Password').fill(e2eAdminPassword);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/m$/);

  const navigation = page.getByRole('navigation', {
    name: 'Seller navigation',
  });
  await expect(navigation).toBeVisible();
  const header = page.locator('header').first();
  await expect(
    header.getByText('North Coast Studio', {
      exact: true,
    }),
  ).toBeVisible();
  // 商家登录状态下顶栏固定包含语言切换、深浅外观与退出登录三个图标按钮
  await expect(header.getByRole('button')).toHaveCount(3);
  await expect(page.locator('.preferences')).toHaveCount(0);
  await expect(
    navigation.getByRole('button', { name: 'Publish', exact: true }),
  ).toBeVisible();
  for (const label of [
    'Switch to Chinese',
    /^Appearance:/i,
    'Sign out',
  ]) {
    const box = await header.getByRole('button', { name: label }).boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(32);
    expect(box?.height).toBeGreaterThanOrEqual(32);
  }
  await expect(
    page
      .getByTestId('admin-mobile-shell-content')
      .locator('main')
      .getByRole('button', { name: /sign out/i }),
  ).toHaveCount(0);
  await expect(navigation.getByRole('button')).toHaveCount(1);
  await expect(page.getByRole('link', { name: /workbench/i })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);


  // 先验证发布抽屉无多余关闭按钮且点击外层遮罩即可关闭
  await navigation
    .getByRole('button', { name: 'Publish', exact: true })
    .click();
  const publishDrawer = page.getByRole('dialog', { name: 'Quick Publish' });
  await expect(publishDrawer).toBeVisible();
  await expect(publishDrawer.getByRole('button', { name: /close/i })).toHaveCount(0);
  await page.mouse.click(10, 10);
  await expect(publishDrawer).toHaveCount(0);

  await navigation
    .getByRole('button', { name: 'Publish', exact: true })
    .click();
  await expect(publishDrawer).toBeVisible();
  await publishDrawer.getByRole('button', { name: 'Publish Product' }).click();
  await expect(page).toHaveURL(/\/admin\/products\/new$/);
  await expect(navigation).toBeVisible();
  const breadcrumb = page.getByTestId('mobile-shell-breadcrumb');
  await expect(breadcrumb).toBeVisible();
  await expect(page.getByTestId('mobile-shell-back')).toBeVisible();
  const backBox = await page.getByTestId('mobile-shell-back').boundingBox();
  expect(backBox?.width).toBeGreaterThanOrEqual(32);
  expect(backBox?.height).toBeGreaterThanOrEqual(32);
  await expect(breadcrumb.getByTestId('mobile-shell-page-title')).toBeVisible();
  await expect(header.getByText('North Coast Studio')).toHaveCount(0);
  const breadcrumbFontSize = await breadcrumb.evaluate((el) =>
    parseFloat(getComputedStyle(el).fontSize),
  );
  expect(breadcrumbFontSize).toBeGreaterThanOrEqual(12);
  await expectNoHorizontalOverflow(page);

  await page.screenshot({
    path: testInfo.outputPath('seller-mobile-shell.png'),
    fullPage: true,
  });
});

test('verifies tasks 28-31 UI fixes, N-level title alignment, and seller settings hierarchy', async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'chromium-mobile',
    'Runs once on mobile Chromium viewport.',
  );

  // 1. 登录商家并检查 N-level 快捷入口与目标页标题一致性
  await page.goto('/admin/login?lang=zh-CN');
  await page.getByLabel(/邮箱|Email/i).fill(e2eAdminEmail);
  await page.getByLabel(/密码|Password/i).fill(e2eAdminPassword);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page).toHaveURL(/\/m(?:\?|$)/);

  for (const [entryLabel, expectedTitle] of [
    ['经营分析', '经营分析'],
    ['账号与设备', '账号与设备'],
    ['笔记看款', '笔记看款'],
  ]) {
    await page.goto('/admin?lang=zh-CN');
    await page.getByRole('link', { name: entryLabel, exact: true }).click();
    await expect(page.getByTestId('mobile-shell-page-title')).toHaveText(
      expectedTitle,
    );
  }

  // 2. 商家端 -> 我的 -> 个人设置：N1 -> N2 归属锚定 + 语言下拉可见文本
  await page.goto('/admin?lang=zh-CN');
  await page.getByRole('link', { name: '个人设置', exact: true }).click();
  await expect(page).toHaveURL(/\/set/);
  await expect(page.getByTestId('mobile-shell-back')).toBeVisible();
  const setBreadcrumb = page.getByTestId('mobile-shell-breadcrumb');
  await expect(setBreadcrumb.getByRole('link', { name: '我的' })).toHaveAttribute(
    'href',
    '/admin',
  );
  await expect(page.getByTestId('mobile-shell-page-title')).toHaveText('个人设置');
  const langValueBox = await page
    .locator('.ac-language-switcher [data-slot="select-trigger"] span')
    .first()
    .boundingBox();
  expect(langValueBox?.width ?? 0).toBeGreaterThan(10);
  await expect(page.getByText('保持商家底部导航')).toHaveCount(0);
  await expect(page.locator('#seller-mode-keep')).toHaveCount(0);
  await expect(page.getByLabel('主题主色')).toBeVisible();
  await expect(page.getByLabel('主题强调色')).toBeVisible();
  await page.getByLabel('主题主色').fill('#2a6b53');
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--primary'),
      ),
    )
    .toBe('#2a6b53');
  await page.getByRole('button', { name: '恢复默认' }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--primary'),
      ),
    )
    .toBe('');

  // 2.5 公开目录分页文案（上一页/下一页）与法律页中文本地化
  await page.goto('/catalog?lang=zh-CN');
  await expect(page.getByRole('button', { name: '上一页' })).toBeVisible();
  await expect(page.getByRole('button', { name: '下一页' })).toBeVisible();
  await page.goto('/privacy-policy?lang=zh-CN');
  await expect(page.getByText(/HttpOnly 的 Cookie/)).toBeVisible();

  // 3. 商品管理页顶部无孤立空白角标行
  await page.goto('/admin/products?lang=zh-CN');
  await expect(page.locator('#admin-product-create-form')).toBeAttached();
  const topStripCount = await page
    .locator('main section > div.flex.items-center.justify-end')
    .count();
  expect(topStripCount).toBe(0);

  // 4. 店铺设置页货币与时区均为下拉列表，且不再包含通用主题色设置
  await page.goto('/admin/settings?lang=zh-CN');
  await expect(page.getByLabel('主题主色')).toHaveCount(0);
  await expect(page.getByLabel('主题强调色')).toHaveCount(0);
  await expect(page.getByLabel('默认货币')).toBeVisible();
  const currencySlotCount = await page
    .locator('label', { hasText: '默认货币' })
    .locator('[data-slot="select"]')
    .count();
  expect(currencySlotCount).toBe(1);
  const tzSlotCount = await page
    .locator('label', { hasText: '店铺时区' })
    .locator('[data-slot="select"]')
    .count();
  expect(tzSlotCount).toBe(1);
  const storeQrCard = page.getByLabel('店铺二维码');
  await expect(storeQrCard).toBeVisible();
  await expect(storeQrCard.getByRole('link', { name: '下载 PNG 二维码' })).toHaveAttribute(
    'download',
    'store-qr.png',
  );

  // 5. 订单管理页“查看明细”弹出可视抽屉
  await page.goto('/admin/orders?lang=zh-CN');
  const detailBtn = page.getByRole('button', { name: '查看明细' }).first();
  if (await detailBtn.count()) {
    await detailBtn.click();
    const drawer = page.getByRole('dialog', { name: '订单明细' });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: '收起明细' }).click();
    await expect(drawer).toHaveCount(0);
  }
});
