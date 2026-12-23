import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { e2eAdminEmail, e2eAdminPassword, uploadFiles } from './fixtures.js';

const ADMIN_ENTRY_CODE =
  process.env.VITE_ADMIN_ENTRY_CODE ??
  process.env.ADMIN_ENTRY_CODE ??
  'e2eAdm';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? e2eAdminEmail;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? e2eAdminPassword;

test.describe.serial('用户态与商家端 N 级入口/交互/表单/下拉搜索全覆盖 (Headless Playwright)', () => {
  test.use({ serviceWorkers: 'block' });

  const uniqueTag = Date.now().toString(36);
  const testCategoryName = `PW-Cat-${uniqueTag}`;
  const testProductName = `PW-Product-${uniqueTag}`;
  const testAlbumTitle = `PW-Album-${uniqueTag}`;
  const testFolderName = `PW-Folder-${uniqueTag}`;
  const testGroupName = `PW-VIP-${uniqueTag}`;

  function attachErrorTracker(page: Page) {
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];
    page.on('pageerror', (err) => {
      if (/due to access control checks\./i.test(err.message)) return;
      pageErrors.push(err.message);
    });
    page.on('response', (res) => {
      if (res.status() >= 500 && !res.url().includes('__mock_502__')) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });
    return {
      assertClean() {
        expect(pageErrors, `Uncaught pageerrors: ${pageErrors.join('; ')}`).toEqual([]);
        expect(serverErrors, `5xx responses: ${serverErrors.join('; ')}`).toEqual([]);
      },
    };
  }

  async function dismissCookieBannerIfVisible(page: Page) {
    const banner = page.locator('aside[aria-label="Cookie Consent"]');
    if (await banner.isVisible().catch(() => false)) {
      const btn = banner.getByRole('button').first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
      }
    }
  }

  async function completeOnboardingDrawerIfVisible(
    page: Page,
    name = `User.${uniqueTag.slice(0, 6)}`,
  ) {
    const drawer = page.getByTestId('visitor-onboarding-drawer');
    if (await drawer.isVisible({ timeout: 3000 }).catch(() => false)) {
      await drawer.locator('#visitor-onboarding-name').fill(name);
      await drawer.locator('#visitor-onboarding-contact').fill('pw@example.com');
      await drawer.locator('form button[type="submit"]').click();
      await expect(drawer).toBeHidden({ timeout: 5000 });
    }
  }

  test('01 - 用户态：N1/N2/N3 入口、搜款筛选/dropdown/select/search、动态、相册、好友、设置与法律条款', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tracker = attachErrorTracker(page);

    // 1. N1 根路径 / 搜款首页：空状态抽屉 + 搜索框（含连续点击搜索 logo 必发请求）
    await page.goto('/', { waitUntil: 'networkidle' });
    await completeOnboardingDrawerIfVisible(page, `PWUser-${uniqueTag.slice(0, 4)}`);
    await dismissCookieBannerIfVisible(page);

    // Wave 2 反收录守卫：robots.txt Disallow + noindex meta + 零 hreflang 标签
    const robotsRes = await page.request.get('/robots.txt');
    expect(robotsRes.status()).toBe(200);
    expect(robotsRes.headers()['x-robots-tag']).toContain('noindex');
    expect(await robotsRes.text()).toContain('Disallow: /');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      'content',
      /noindex.*nofollow/i,
    );
    await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(0);
    const srcsetImgs = page.locator('img[srcset]');
    if ((await srcsetImgs.count()) > 0) {
      const firstSrcSet = await srcsetImgs.first().getAttribute('srcset');
      expect(firstSrcSet).toContain('480w');
      expect(firstSrcSet).toContain('1600w');
    }

    // 校验搜款列表统一分页栏（共 x 条 + 每页 N 条下拉切换触发服务端重载）与表格移动端卡片化无横滚
    const catalogPagination = page.getByTestId('pagination-bar').first();
    if (await catalogPagination.isVisible().catch(() => false)) {
      await expect(page.getByTestId('pagination-total').first()).toContainText(/共\s*\d+\s*条|Total\s*\d+/);
      const pageSizeSelect = page.getByTestId('pagination-page-size').first();
      await expect(pageSizeSelect).toBeVisible();
      const [pageSizeRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/public/products') &&
            res.url().includes('pageSize=10') &&
            res.request().method() === 'GET',
        ),
        pageSizeSelect.selectOption('10'),
      ]);
      expect(pageSizeRes.status()).toBe(200);
    }

    const searchInput = page.locator('[role="search"] input[type="search"]').first();
    const searchBtn = page.locator('[role="search"] button').first();
    await expect(searchInput).toBeVisible();
    await expect(searchBtn).toBeVisible();
    await searchInput.fill('cotton');
    const [catalogSearchRes1] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/public/products') &&
          res.url().includes('q=cotton') &&
          res.request().method() === 'GET',
      ),
      searchBtn.click(),
    ]);
    expect(catalogSearchRes1.status()).toBe(200);
    const [catalogSearchRes2] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/public/products') &&
          res.url().includes('q=cotton') &&
          res.request().method() === 'GET',
      ),
      searchBtn.click(),
    ]);
    expect(catalogSearchRes2.status()).toBe(200);

    // 切换三态展示模式 logo 按钮
    const displayToggle = page.getByTestId('catalog-display-toggle');
    await expect(displayToggle).toBeVisible();
    await displayToggle.click();

    // 展开高级筛选 dropdown：测试 select（分类/排序/方向）、货号 SearchInput 与重置
    const filterDetails = page.locator('details').first();
    await filterDetails.locator('summary').click();
    await expect(filterDetails).toHaveAttribute('open', '');
    const itemNumberSearch = filterDetails.locator('[role="search"] input[type="search"]').first();
    const itemNumberBtn = filterDetails.locator('[role="search"] button').first();
    await itemNumberSearch.fill('SKU-TEST');
    const [itemNumRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/public/products') &&
          res.url().includes('itemNumber=SKU-TEST') &&
          res.request().method() === 'GET',
      ),
      itemNumberBtn.click(),
    ]);
    expect(itemNumRes.status()).toBe(200);
    const filterSelects = filterDetails.locator('select');
    const sortBySelect = filterSelects.filter({ has: page.locator('option[value="itemNumber"]') }).first();
    if (await sortBySelect.count()) {
      await sortBySelect.selectOption('name');
    }
    const catalogFilterOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(catalogFilterOverflow).toBeLessThanOrEqual(2);

    // 刷新页面验证抽屉不重复弹出
    await page.reload({ waitUntil: 'networkidle' });
    await dismissCookieBannerIfVisible(page);
    await expect(page.getByTestId('visitor-onboarding-drawer')).toHaveCount(0);

    // 2. N1 动态页 /feed：已移除重复搜索栏（搜索收敛至“搜款”一级入口）
    await page.locator('nav a[href="/feed"]').first().click();
    await expect(page).toHaveURL(/\/feed$/);
    await expect(page.locator('form[role="search"] input[type="search"]')).toHaveCount(0);

    // 3. N1 我的收藏 /favorites -> N2 /albums/:slug：验证相册详情与询价服务条款链接
    await page.locator('nav a[href="/favorites"]').first().click();
    await expect(page).toHaveURL(/\/favorites$/);
    await page.waitForLoadState('networkidle');
    const albumCardLink = page.locator('main a[href^="/albums/"]').first();
    if (await albumCardLink.isVisible().catch(() => false)) {
      await albumCardLink.click();
      await expect(page).toHaveURL(/\/albums\/[^/]+/);
      // 确保不存在 /p/ 死链
      await expect(page.locator('a[href^="/p/"]')).toHaveCount(0);
      // 验证底部「发送询价」横幅默认收起，点击展开后展示表单与法律链接，再点击收起且无横向溢出
      const inquiryBanner = page.getByTestId('inquiry-banner');
      await expect(inquiryBanner).toBeVisible();
      await expect(inquiryBanner).not.toHaveAttribute('open', '');
      await inquiryBanner.locator('summary').click();
      await expect(inquiryBanner).toHaveAttribute('open', '');
      await expect(inquiryBanner.locator('input[name="contact"]')).toBeVisible();
      await expect(inquiryBanner.locator('a[href="/privacy-policy"]')).toBeVisible();
      await expect(inquiryBanner.locator('a[href="/terms-of-service"]')).toBeVisible();
      const albumOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(albumOverflow).toBeLessThanOrEqual(2);
      await inquiryBanner.locator('summary').click();
      await expect(inquiryBanner).not.toHaveAttribute('open', '');
    }

    // 4. N1 我的/设置页 /settings：含个性化设置公共模板 + 海报模板仅开放切换不含文本字段 + 推送开关 + 注销重置
    await page.locator('nav a[href="/settings"]').first().click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByTestId('personalization-settings-panel')).toBeVisible();
    await page.getByTestId('settings-poster-template').click();
    await expect(page.getByTestId('poster-template-apply')).toBeVisible();
    await expect(page.getByTestId('poster-picker-subtitle')).toHaveCount(0);
    await expect(page.getByTestId('poster-picker-footer')).toHaveCount(0);
    await page.getByRole('dialog').getByRole('button', { name: /取消|Cancel/i }).last().click();
    await expect(page.getByTestId('poster-template-apply')).toHaveCount(0);
    const pushSwitch = page.locator('#push-alerts-switch');
    await expect(pushSwitch).toBeVisible();
    await expect(pushSwitch).toBeEnabled();
    const initialChecked = await pushSwitch.getAttribute('aria-checked');
    const [putRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/public/push-subscription') &&
          res.request().method() === 'PUT',
      ),
      pushSwitch.click(),
    ]);
    expect(putRes.status()).toBe(200);
    await expect(pushSwitch).toHaveAttribute(
      'aria-checked',
      initialChecked === 'true' ? 'false' : 'true',
    );

    await dismissCookieBannerIfVisible(page);
    const pwaBanner = page.getByTestId('pwa-install-banner');
    if (await pwaBanner.isVisible().catch(() => false)) {
      await pwaBanner.locator('button').last().click();
      await expect(pwaBanner).toBeHidden();
    }
    const deleteBtn = page
      .getByRole('button', { name: /注销站内身份|Delete identity|Sign out/i })
      .first();
    if (await deleteBtn.isVisible().catch(() => false)) {
      await deleteBtn.click();
      const confirmDialog = page.getByRole('dialog');
      if (await confirmDialog.isVisible({ timeout: 2000 }).catch(() => false)) {
        const confirmInput = confirmDialog.locator('input').first();
        const placeholder =
          (await confirmInput.getAttribute('placeholder')) ?? 'DELETE';
        await confirmInput.fill(placeholder);
        await confirmDialog
          .getByRole('button', {
            name: /Confirm & Delete Data|确认注销并删除数据/i,
          })
          .click();
      }
      await expect(page).toHaveURL(/\/$/);
      await page.waitForLoadState('networkidle');
    }

    // 6. N2 法律条款页：验证无未替换模板占位符及移动端清单表格无横向溢出
    await page.goto('/privacy-policy', { waitUntil: 'networkidle' });
    await expect(page.locator('article')).not.toContainText('【站点运营主体名称】');
    await expect(page.locator('article')).not.toContainText('【隐私保护联系邮箱】');
    await page.goto('/privacy-policy#checklist', { waitUntil: 'networkidle' });
    const checklistTableWrapper = page.locator('#legal-checklist-table [data-slot="table-wrapper"]');
    await expect(checklistTableWrapper).toBeVisible();
    const checklistOverflow = await checklistTableWrapper.evaluate(
      (el) => el.scrollWidth - el.clientWidth,
    );
    expect(checklistOverflow).toBeLessThanOrEqual(2);
    await page.goto('/terms-of-service', { waitUntil: 'networkidle' });
    await expect(page.locator('article')).not.toContainText('【站点运营主体名称】');

    tracker.assertClean();
  });

  test('02 - 商家端：N1/N2 入口、全量表单与 dropdown+input+select+search 交互验证', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const tracker = attachErrorTracker(page);

    // 1. N1 登录页：无忘记密码、眼睛显隐、保存设备凭证登录
    await page.goto(`/${ADMIN_ENTRY_CODE}/login`, { waitUntil: 'networkidle' });
    await expect(
      page.getByRole('button', { name: /Forgot password|忘记密码/i }),
    ).toHaveCount(0);

    await page.locator('input[autocomplete="username"]').fill(ADMIN_EMAIL);
    const passwordInput = page.locator('input[autocomplete="current-password"]');
    await passwordInput.fill(ADMIN_PASSWORD);
    const eyeToggle = page.locator('button[data-slot="password-toggle"]');
    await expect(eyeToggle).toBeVisible();
    const eyeSvgBox = await eyeToggle.locator('svg').boundingBox();
    expect(eyeSvgBox?.width ?? 0).toBeGreaterThanOrEqual(12);
    expect(eyeSvgBox?.height ?? 0).toBeGreaterThanOrEqual(12);
    await eyeToggle.click();
    await expect(passwordInput).toHaveAttribute('type', 'text');
    await eyeToggle.click();
    await expect(passwordInput).toHaveAttribute('type', 'password');

    const [loginRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/auth/login') &&
          res.request().method() === 'POST',
      ),
      page.locator('form button[type="submit"]').click(),
    ]);
    expect(loginRes.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/?$`));

    // 无右上角退出按钮 + 无账号设备/跳往用户设置入口 + 个性化设置公共模板 + 指标跳转与手动刷新
    await expect(
      page.locator('header button[aria-label*="Sign out"], header button[aria-label*="退出"]'),
    ).toHaveCount(0);
    await expect(page.locator(`a[href="/${ADMIN_ENTRY_CODE}/account"]`)).toHaveCount(0);
    await expect(page.locator('a[href="/settings"]')).toHaveCount(0);
    await expect(page.getByTestId('personalization-settings-panel')).toBeVisible();
    await page.getByTestId('personalization-panel-toggle').click();
    await expect(page.getByTestId('settings-poster-template')).toBeVisible();
    await expect(page.locator('#push-alerts-switch')).toHaveCount(0);
    const dashboardMetricLink = page.locator('[data-metric-link="publishedProducts"]');
    await expect(dashboardMetricLink).toBeVisible();
    await expect(page.getByTestId('admin-tab-products')).toBeVisible();
    await expect(page.locator(`nav a[href="/${ADMIN_ENTRY_CODE}/leads"]`)).toBeVisible();
    await expect(page.locator(`nav a[href="/${ADMIN_ENTRY_CODE}/products/new"]`)).toBeVisible();
    const [refreshRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/dashboard') &&
          res.request().method() === 'GET',
      ),
      page.locator('[data-slot="dashboard-refresh"]').click(),
    ]);
    expect(refreshRes.status()).toBe(200);
    await dashboardMetricLink.click();
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/products`));
    await page.waitForLoadState('networkidle');

    // 2. N1 媒体库 /media：上传限制提醒 + 非法文件过滤 + 队列分页 + MP4 转码完成（低频 ids 轮询）+ 缩略图选中 + SelectWithAdd
    await page.goto(`/${ADMIN_ENTRY_CODE}/media`, { waitUntil: 'networkidle' });
    await expect(page.locator('main')).toContainText(/JPEG.*MP4/);
    await expect(page.locator('main')).toContainText(/\d+\s*(MB|KB|GB)/);

    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles([
      { name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('not media') },
      { name: 'fake.jpg', mimeType: 'text/plain', buffer: Buffer.from('fake image') },
    ]);
    await expect(
      page.locator('ul[aria-label="上传队列"], ul[aria-label="Upload queue"]'),
    ).toHaveCount(0);

    const mediaSortNewestRequests: string[] = [];
    const onMediaReq = (req: { url(): string }) => {
      if (req.url().includes('/api/v1/admin/media') && req.url().includes('sort=newest')) {
        mediaSortNewestRequests.push(req.url());
      }
    };
    page.on('request', onMediaReq);

    const tmpMediaDir = mkdtempSync(join(tmpdir(), 'pw-mp4-'));
    const tmpMp4Path = join(tmpMediaDir, `sample-${uniqueTag}.mp4`);
    let mp4Buffer: Buffer;
    try {
      execFileSync(
        'ffmpeg',
        [
          '-f',
          'lavfi',
          '-i',
          'color=c=blue:s=32x32:d=0.5',
          '-pix_fmt',
          'yuv420p',
          '-c:v',
          'libx264',
          '-t',
          '0.5',
          '-metadata',
          `title=${uniqueTag}`,
          '-y',
          tmpMp4Path,
        ],
        { stdio: 'ignore' },
      );
      mp4Buffer = readFileSync(tmpMp4Path);
    } finally {
      rmSync(tmpMediaDir, { recursive: true, force: true });
    }

    const batchFiles = [
      ...uploadFiles(testInfo, 11, uniqueTag),
      {
        name: `pw-video-${uniqueTag}.mp4`,
        mimeType: 'video/mp4',
        buffer: mp4Buffer,
      },
    ];
    await fileInput.setInputFiles(batchFiles);

    const uploadQueueList = page.locator(
      'ul[aria-label="上传队列"], ul[aria-label="Upload queue"]',
    );
    await expect(uploadQueueList).toBeVisible({ timeout: 15_000 });
    // 验证上传队列列表支持分页（12 个合法素材 > 每页 10 条，出现 1 / 2 页码）
    await expect(page.locator('main')).toContainText('1 / 2');
    await page.getByRole('button', { name: /下一页|Next/i }).first().click();
    await expect(page.locator('main')).toContainText('2 / 2');
    await expect(uploadQueueList).toContainText(`pw-video-${uniqueTag}.mp4`);
    // 等待后台 task-worker 将 MP4 从 processing 转码为 ready
    await expect(
      uploadQueueList.locator('li', { hasText: `pw-video-${uniqueTag}.mp4` }),
    ).toContainText('ready', { timeout: 45_000 });
    expect(mediaSortNewestRequests).toEqual([]);
    page.off('request', onMediaReq);

    // 验证素材库缩略图点击即可选中
    const firstMediaThumbBtn = page
      .locator('main ul li button[aria-pressed]')
      .first();
    await expect(firstMediaThumbBtn).toBeVisible();
    await firstMediaThumbBtn.click();
    await expect(firstMediaThumbBtn).toHaveAttribute('aria-pressed', 'true');

    const addFolderBtn = page
      .locator('button[aria-label*="文件夹"], button[aria-label*="folder" i]')
      .first();
    if (await addFolderBtn.isVisible().catch(() => false)) {
      await addFolderBtn.click();
      const modal = page.getByRole('dialog');
      await expect(modal).toBeVisible();
      await modal.locator('input').fill(testFolderName);
      await modal.locator('button[type="submit"]').click();
      await expect(page.locator('select:not([data-testid="pagination-page-size"])').first()).toContainText(testFolderName);
    }

    // 3. N1 商品管理 /products -> 新增跳转 /products/new -> N2 商品编辑 /products/:id
    await page.goto(`/${ADMIN_ENTRY_CODE}/products`, { waitUntil: 'networkidle' });

    // 展开筛选下拉面板，通过 TaxonomySelectWithAdd “+” 弹窗真实新建分类并回填下拉
    const filterToggleBtn = page.locator('[data-slot="filter-toggle"]').first();
    if (await filterToggleBtn.isVisible().catch(() => false)) {
      await filterToggleBtn.click();
    }
    const addCategoryBtn = page
      .locator('button[aria-label*="分类"], button[aria-label*="category" i]')
      .first();
    if (await addCategoryBtn.isVisible().catch(() => false)) {
      await addCategoryBtn.click();
      const catModal = page.getByRole('dialog');
      await expect(catModal).toBeVisible();
      await catModal.locator('input').fill(testCategoryName);
      await catModal.locator('button[type="submit"]').click();
      await expect(page.locator('select:not([data-testid="pagination-page-size"])').first()).toContainText(testCategoryName);
      // 恢复筛选为全部分类，以便列表显示新商品
      await page.locator('select:not([data-testid="pagination-page-size"])').first().selectOption('');
    }

    const createProductForm = page.locator('#admin-product-create-form');
    await expect(createProductForm).toBeVisible();
    await createProductForm.locator('input').first().fill(testProductName);
    await createProductForm.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/products/new\\?name=`));

    const newProductSku = page.locator('form input').nth(2);
    if (await newProductSku.isVisible().catch(() => false)) {
      await newProductSku.fill(`SKU-${uniqueTag}`);
    }
    const [prodCreateRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products') &&
          res.request().method() === 'POST',
      ),
      page.locator('form button[type="submit"]').first().click(),
    ]);
    expect(prodCreateRes.status()).toBe(201);
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/products/[0-9a-f-]+$`));

    // 返回商品管理列表页继续测试 Excel 导入与搜索
    await page.goto(`/${ADMIN_ENTRY_CODE}/products`, { waitUntil: 'networkidle' });

    // 3a. Excel 批量导入预览与执行
    const importDetails = page.locator('details').filter({
      hasText: /Import catalog from Excel|Excel 表格批量导入/i,
    });
    await importDetails.locator('summary').click();
    const csvName = `PW-Import-${uniqueTag}`;
    const [previewRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/catalog-imports/preview') &&
          res.request().method() === 'POST',
      ),
      importDetails.locator('input[type="file"]').setInputFiles({
        name: `catalog-${uniqueTag}.csv`,
        mimeType: 'text/csv',
        buffer: Buffer.from(`Name,SKU,Price,Currency\n${csvName},IMP-${uniqueTag},49.50,AUD\n`),
      }),
    ]);
    expect(previewRes.status()).toBe(201);
    const [execRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/catalog-imports/execute') &&
          res.request().method() === 'POST',
      ),
      importDetails.getByRole('button', { name: /Import catalog|开始导入/i }).click(),
    ]);
    expect(execRes.ok()).toBe(true);
    await expect(page.getByRole('link', { name: csvName }).first()).toBeVisible({ timeout: 15_000 });

    // 验证商品管理搜索栏与「点击商品名称整行/状态标签」均可跳转 N2 商品详情页
    const prodSearchInput = page.locator('[role="search"] input[type="search"]').first();
    const prodSearchBtn = page.locator('[role="search"] button').first();
    await expect(prodSearchInput).toBeVisible();
    await prodSearchInput.fill(testProductName);
    const [prodSearchRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products/search') &&
          res.request().method() === 'GET',
      ),
      prodSearchBtn.click(),
    ]);
    expect(prodSearchRes.status()).toBe(200);
    const firstProductRowLink = page
      .locator(`a[href*="/${ADMIN_ENTRY_CODE}/products/"]`)
      .first();
    await expect(firstProductRowLink).toBeVisible();
    await firstProductRowLink.locator('span').last().click();
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/products/[^/]+$`));

    // N2 商品详情页内 SearchInput 媒体过滤 + 规格价格连续小数输入 + 模式 A 主价与唯一规格价双向同步持久化校验
    const productEditorMediaSearch = page
      .locator('[role="search"] input[type="search"]')
      .first();
    await expect(productEditorMediaSearch).toBeVisible();
    await productEditorMediaSearch.fill('sample');
    await expect(productEditorMediaSearch).toHaveValue('sample');

    const topPriceInput = page.getByLabel(/^Price$|^价格$/i).first();
    const firstVariantPriceInput = page.getByPlaceholder(/^Price$|^规格价格$/i).first();
    await firstVariantPriceInput.fill('');
    await firstVariantPriceInput.pressSequentially('18.5');
    await expect(firstVariantPriceInput).toHaveValue('18.5');
    await expect(topPriceInput).toHaveValue('18.5');

    await topPriceInput.fill('');
    await topPriceInput.pressSequentially('26.75');
    await expect(firstVariantPriceInput).toHaveValue('26.75');

    const [prodSaveRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products/') &&
          res.request().method() === 'PATCH',
      ),
      page.locator('form button[type="submit"]').first().click(),
    ]);
    expect(prodSaveRes.status()).toBe(200);
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByLabel(/^Price$|^价格$/i).first()).toHaveValue('26.75');
    await expect(page.getByPlaceholder(/^Price$|^规格价格$/i).first()).toHaveValue('26.75');

    // 4. N1 相册管理 /albums -> N2 相册编辑 /albums/:id（先经空白页或等待空闲避免 WPEWebProcess 跨文档切页断言崩溃）
    await page.goto('about:blank');
    await page.goto(`/${ADMIN_ENTRY_CODE}/albums`, { waitUntil: 'networkidle' });
    const createAlbumCard = page.locator('#admin-album-create-form');
    await expect(createAlbumCard).toBeVisible();
    await createAlbumCard.locator('input').first().fill(testAlbumTitle);
    const [albumCreateRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/albums') &&
          res.request().method() === 'POST',
      ),
      createAlbumCard.locator('button[type="submit"]').click(),
    ]);
    expect(albumCreateRes.status()).toBe(201);

    // 相册管理搜索栏 + 状态 select
    const albumSearchInput = page.locator('[role="search"] input[type="search"]').first();
    const albumSearchBtn = page.locator('[role="search"] button').first();
    await expect(albumSearchInput).toBeVisible();
    await albumSearchInput.fill(testAlbumTitle);
    const [albumSearchRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/albums') &&
          res.request().method() === 'GET',
      ),
      albumSearchBtn.click(),
    ]);
    expect(albumSearchRes.status()).toBe(200);

    // 先发布相册，再触发分享弹窗（/to?code= + 复制链接/图片）
    const publishAlbumBtn = page.getByRole('button', { name: /^(?:发布|Publish)$/i }).first();
    await expect(publishAlbumBtn).toBeVisible();
    const [albumPublishRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/albums/') &&
          res.url().endsWith('/publish') &&
          res.request().method() === 'POST',
      ),
      publishAlbumBtn.click(),
    ]);
    expect(albumPublishRes.status()).toBe(200);

    const shareBtn = page.getByRole('button', { name: /^(?:分享|Share)$/i }).first();
    await expect(shareBtn).toBeVisible();
    await shareBtn.click();
    const shareDialog = page.getByRole('dialog');
    await expect(shareDialog).toBeVisible();
    await expect(shareDialog.getByRole('button', { name: /复制分享链接|Copy share link/i })).toBeVisible();
    await expect(shareDialog.getByRole('button', { name: /保存分享图片|Save share poster/i })).toBeVisible();
    await expect(shareDialog.getByTestId('share-poster-preview')).toBeVisible();
    await expect(shareDialog.getByTestId('share-private-kit')).toBeVisible();
    await expect(shareDialog.getByTestId('share-copy-caption')).toBeEnabled();
    await expect(shareDialog.getByTestId('share-nine-grid-btn')).toBeEnabled();
    await expect(shareDialog.locator('code')).toContainText('/to?code=');
    const shortUrlText = (await shareDialog.locator('code').textContent())?.trim() ?? '';
    await shareDialog.getByRole('button', { name: /关闭分享弹窗|Close share dialog/i }).click();

    // 进入 N2 相册详情编辑页：测试「素材与商品排序」搜索 + 「选择关联商品」搜索 + 保存表单
    await page.locator(`a[href*="/${ADMIN_ENTRY_CODE}/albums/"]`).first().click();
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/albums/[^/]+$`));
    // 素材/商品选择收口为按钮弹窗；先等待页内数据就绪并关闭可能遮挡按钮的 PWA 安装提示横幅
    const pickMediaBtn = page.getByTestId('album-pick-media');
    await expect(pickMediaBtn).toBeVisible();
    await page.waitForLoadState('networkidle');
    const albumEditorPwaBanner = page.getByTestId('pwa-install-banner');
    if (await albumEditorPwaBanner.isVisible().catch(() => false)) {
      await albumEditorPwaBanner.locator('button').last().click();
      await expect(albumEditorPwaBanner).toBeHidden();
    }
    await pickMediaBtn.scrollIntoViewIfNeeded();
    await pickMediaBtn.click();
    const albumPickerDialog = page.getByTestId('album-picker-dialog');
    await expect(albumPickerDialog).toBeVisible();
    const albumMediaSearchInput = page.getByRole('searchbox', {
      name: /Filter media by file name|按文件名筛选素材/,
    });
    const albumMediaSearchBox = page.locator('[role="search"]').filter({ has: albumMediaSearchInput });
    await expect(albumMediaSearchInput).toBeVisible();
    await albumMediaSearchInput.fill('test-img');
    const [albumMediaSearchRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/media') &&
          res.url().includes('q=test-img') &&
          res.request().method() === 'GET',
      ),
      albumMediaSearchBox.locator('button').click(),
    ]);
    expect(albumMediaSearchRes.status()).toBe(200);

    // 取消不改写原已选：关闭素材弹窗后再打开「选择关联商品」弹窗
    await albumPickerDialog.getByRole('button', { name: /^(Cancel|取消)$/ }).click();
    await expect(albumPickerDialog).toBeHidden();
    const pickProductsBtn = page.getByTestId('album-pick-products');
    await pickProductsBtn.scrollIntoViewIfNeeded();
    await pickProductsBtn.click();
    await expect(albumPickerDialog).toBeVisible();
    const albumProdSearchInput = page.getByRole('searchbox', {
      name: /Search products by name, item number, or SKU|按名称、货号或 SKU 搜索商品/,
    });
    if ((await albumProdSearchInput.count()) >= 1) {
      const albumProdSearchBox = page.locator('[role="search"]').filter({ has: albumProdSearchInput });
      await albumProdSearchInput.fill(testProductName);
      const [albumProdSearchRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/admin/products/search') &&
            res.request().method() === 'GET',
        ),
        albumProdSearchBox.locator('button').click(),
      ]);
      expect(albumProdSearchRes.status()).toBe(200);
      expect(albumProdSearchRes.url()).toContain('status=published');
      await expect(albumPickerDialog.locator('[data-slot="badge"]')).toHaveCount(0);
    }
    await albumPickerDialog.getByTestId('album-picker-confirm').click();
    await expect(albumPickerDialog).toBeHidden();

    // 390px 视口无横向溢出
    const editorOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(editorOverflow).toBeLessThanOrEqual(2);

    const [albumSaveRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/albums/') &&
          res.request().method() === 'PUT',
      ),
      page.locator('form button[type="submit"]').first().click(),
    ]);
    expect(albumSaveRes.status()).toBe(200);

    // 5. N1 客户定价 /pricing：SelectWithAdd “+” 弹窗新建定价分组
    await page.goto(`/${ADMIN_ENTRY_CODE}/pricing`, { waitUntil: 'networkidle' });
    const addGroupBtn = page.getByRole('button', { name: /创建分组|新建定价分组|Create group/i });
    if (await addGroupBtn.isVisible().catch(() => false)) {
      await addGroupBtn.click();
      const modal = page.getByRole('dialog');
      const modalClosePos = await modal
        .getByRole('button', { name: /取消|Cancel|关闭|Close/i })
        .first()
        .evaluate((el) => getComputedStyle(el).position);
      expect(modalClosePos).not.toBe('fixed');
      const modalSubmitBox = await modal.locator('button[type="submit"]').boundingBox();
      expect(modalSubmitBox?.height ?? 0).toBeGreaterThanOrEqual(40);
      await modal.locator('input').fill(testGroupName);
      await modal.locator('button[type="submit"]').click();
      await expect(page.locator('select:not([data-testid="pagination-page-size"])').first()).toContainText(testGroupName);
    }
    // 触发一客一价「打开价格预览」独立弹窗：验证使用说明声明、关联商品选择、非法数量内联报错指引、正常报价输出及关闭弹窗
    const openPreviewBtn = page.getByTestId('pricing-open-preview');
    if (await openPreviewBtn.isVisible().catch(() => false) && await openPreviewBtn.isEnabled().catch(() => false)) {
      await openPreviewBtn.click();
      const previewDialog = page.getByTestId('pricing-preview-dialog');
      await expect(previewDialog).toBeVisible();
      await expect(previewDialog).toContainText(/使用说明|How to use/i);
      const pricingPreviewBtn = previewDialog.getByRole('button', { name: /Preview price|预览价格/i });
      const pricingQtyInput = previewDialog.getByRole('spinbutton', { name: /^Quantity$|^数量$/i });
      await pricingQtyInput.fill('0');
      await pricingPreviewBtn.click();
      await expect(previewDialog.getByTestId('pricing-preview-error')).toBeVisible();
      await pricingQtyInput.fill('2');
      const [pricingPreviewRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/admin/pricing/preview') &&
            res.request().method() === 'POST',
        ),
        pricingPreviewBtn.click(),
      ]);
      expect(pricingPreviewRes.status()).toBe(200);
      await expect(previewDialog.locator('output')).toBeVisible();
      await previewDialog.getByRole('button', { name: /关闭|Close/i }).first().click();
      await expect(previewDialog).toBeHidden();
    }
    // 校验草稿商品在后台一客一价预览接口可正常返回报价（公开接口仍拒绝）
    const draftQuoteStatuses = await page.evaluate(async () => {
      const listRes = await fetch('/api/v1/admin/products?status=draft');
      const listBody = (await listRes.json()) as { data?: Array<{ id: string }> };
      const draftId = listBody.data?.[0]?.id;
      if (!draftId) return null;
      const payload = { pricingGroupId: null, items: [{ productId: draftId, variantId: null, quantity: 1 }] };
      const [adminRes, publicRes] = await Promise.all([
        fetch('/api/v1/admin/pricing/preview', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        }),
        fetch('/api/v1/public/pricing/preview', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      ]);
      return { adminStatus: adminRes.status, publicStatus: publicRes.status };
    });
    if (draftQuoteStatuses) {
      expect(draftQuoteStatuses.adminStatus).toBe(200);
      expect(draftQuoteStatuses.publicStatus).toBeGreaterThanOrEqual(400);
    }

    // 发送一条姓名 'sss' 的测试询盘：验证它不会混入好友页，但会在动态页「去处理」带参跳转到客户询价页后高亮定位
    const leadContact = `sss-${uniqueTag}@example.test`;
    const leadCreated = await page.evaluate(async ({ contact }) => {
      const prodRes = await fetch('/api/v1/public/products/search?pageSize=1');
      const prodData = (await prodRes.json()) as { data?: { items?: Array<{ id: string }> } };
      const prodId = prodData.data?.items?.[0]?.id;
      if (!prodId) return false;
      const res = await fetch('/api/v1/public/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AC-Request': '1' },
        body: JSON.stringify({
          targetType: 'product',
          targetId: prodId,
          name: 'sss',
          contact,
          message: 'Verify lead does not mix into admin visitors',
          consent: true,
        }),
      });
      return res.ok;
    }, { contact: leadContact });

    // 6. N1 动态（含访客目录 tab）、订单、线索、评论、统计页全覆盖（账号与设备页已移除）
    for (const sub of ['feed', 'feed?tab=visitors', 'orders', 'leads', 'comments', 'analytics']) {
      await page.goto(`/${ADMIN_ENTRY_CODE}/${sub}`, { waitUntil: 'networkidle' });
      const escapedSub = sub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/${escapedSub}`));
      if (sub === 'feed') {
        await expect(page.locator('main').last()).not.toContainText('zh-CN');
      }
      if (sub === 'feed?tab=visitors') {
        const feedMain = page.locator('main').last();
        if (leadCreated) {
          await expect(feedMain).not.toContainText(leadContact);
        }
        await expect(feedMain).toContainText(/ID:\s*[A-Za-z0-9]{6}/);
        const visitorsText = (await feedMain.innerText()) ?? '';
        const handleMatch = /ID:\s*([A-Za-z0-9]{6})/.exec(visitorsText);
        const targetHandle = handleMatch?.[1] ?? 'ID:';
        const adminVisitorSearch = page
          .locator('form[role="search"] input[type="search"]')
          .first();
        await expect(adminVisitorSearch).toBeVisible();
        await adminVisitorSearch.fill(targetHandle);
        // 每次点击搜索按钮重新拉取访客列表并应用关键词筛选
        const [visitorsSearchRes] = await Promise.all([
          page.waitForResponse(
            (res) =>
              res.url().includes('/api/v1/admin/visitors') &&
              res.request().method() === 'GET',
          ),
          page.locator('form[role="search"] [data-slot="search-submit"]').first().click(),
        ]);
        expect(visitorsSearchRes.status()).toBe(200);
        await expect(feedMain).toContainText(targetHandle);
      }
      if (sub === 'orders') {
        await expect(page.locator('main')).not.toContainText('{count}');
        await expect(page.locator('main')).not.toContainText(')(0)');
        const orderSearch = page.locator('[role="search"] input[type="search"]').first();
        await expect(orderSearch).toBeVisible();
        await orderSearch.fill('test');
        await page.locator('[role="search"] button').first().click();
        const ordersOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(ordersOverflow).toBeLessThanOrEqual(2);
      }
      if (sub === 'leads') {
        await expect(page.locator('[role="search"] input[type="search"]').first()).toBeVisible();
        const leadsOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(leadsOverflow).toBeLessThanOrEqual(2);
      }
    }

    // 验证已移除的 /account 自动重定向回商家首页
    await page.goto(`/${ADMIN_ENTRY_CODE}/account`, { waitUntil: 'networkidle' });
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/?$`));

    // 动态页询价「去处理」带参跳往客户询价页并自动高亮定位
    await page.goto(`/${ADMIN_ENTRY_CODE}/feed`, { waitUntil: 'networkidle' });
    const leadManageLink = page.locator(`a[href*="/${ADMIN_ENTRY_CODE}/leads?"]`).first();
    if (await leadManageLink.isVisible().catch(() => false)) {
      await leadManageLink.click();
      await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/leads\\?`));
      await expect(page.locator('li[data-focused="true"]')).toBeVisible();
    }

    // 7. N1 店铺设置 /settings：无改密表单、无主题配色输入、无二维码样式配置行，验证海报模板下拉与液态店铺二维码
    await page.goto(`/${ADMIN_ENTRY_CODE}/settings`, { waitUntil: 'networkidle' });
    await expect(
      page.getByRole('heading', { name: /Change password|修改密码/i }),
    ).toHaveCount(0);
    await expect(page.locator('input[placeholder="#111827"]')).toHaveCount(0);
    await expect(page.locator('input[placeholder="#2563eb"]')).toHaveCount(0);
    await expect(page.getByTestId('settings-poster-template')).toHaveCount(0);
    await expect(page.getByTestId('settings-qr-template')).toHaveCount(0);
    const storeNameInput = page.locator('form input').first();
    if (!(await storeNameInput.inputValue()).trim()) {
      await storeNameInput.fill('Album Store');
    }
    const pwaBanner = page.getByTestId('pwa-install-banner');
    if (await pwaBanner.isVisible().catch(() => false)) {
      await pwaBanner.locator('button').last().click();
      await expect(pwaBanner).toBeHidden();
    }
    const [settingsPutRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/settings') &&
          res.request().method() === 'PUT',
      ),
      page.locator('form button[type="submit"]').first().click(),
    ]);
    expect(settingsPutRes.status()).toBe(200);
    await expect(page.getByTestId('store-qr-preview-trigger')).toHaveCount(0);
    await expect(page.getByTestId('social-platform-select')).toBeVisible();
    await expect(page.getByTestId('settings-email-receipt-toggle')).toBeVisible();
    await expect(page.getByTestId('settings-order-channels-status')).toBeVisible();
    const settingsOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(settingsOverflow).toBeLessThanOrEqual(2);

    // 先清理可能由中断运行遗留的海报自定义文案，确保默认截图基线与 FM-4/翻译断言幂等
    await page.evaluate(async () => {
      await fetch('/api/v1/admin/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sharePosterSubtitle: null,
          sharePosterFooterText: null,
        }),
      });
    });

    // 验证「分享海报模板」和「店铺二维码模板」交互闭环：用户端只读无文本框 -> 商家端修改文本并保存 -> 商家重开确认更新 + 系统设置保存不冲掉缓存 -> 用户端海报模板图与分享弹窗图均读取数据库更新并反映文本变化 -> 清空恢复校验
    await page.goto('/settings', { waitUntil: 'networkidle' });
    await completeOnboardingDrawerIfVisible(page, `PWPoster-${uniqueTag.slice(0, 4)}`);
    await dismissCookieBannerIfVisible(page);
    await page.getByTestId('settings-poster-template').click();
    await expect(page.getByTestId('poster-picker-subtitle')).toHaveCount(0);
    await expect(page.getByTestId('poster-picker-footer')).toHaveCount(0);
    const defaultUserSlideImg = page
      .getByTestId('poster-template-slide-poster_dark_luxury')
      .locator('img[src^="data:image/png"]');
    await expect(defaultUserSlideImg).toBeVisible();
    const defaultUserSlideSrc = await defaultUserSlideImg.getAttribute('src');
    expect(defaultUserSlideSrc).toBeTruthy();
    await page.getByRole('dialog').getByRole('button', { name: /取消|Cancel/i }).last().click();

    await page.goto(`/${ADMIN_ENTRY_CODE}`, { waitUntil: 'networkidle' });
    await expect(page.locator('a[download="store-qr.png"]')).toBeVisible();
    await expect(
      page.getByTestId('store-qr-preview-trigger').locator('img[src^="data:image/png"]'),
    ).toBeVisible();
    // 验证店铺二维码点击放大查看弹窗（并支持空白处点击退出）
    await page.getByTestId('store-qr-preview-trigger').click();
    await expect(page.getByTestId('store-qr-lightbox')).toBeVisible();
    await page.getByTestId('store-qr-lightbox').click({ position: { x: 8, y: 8 } });
    await expect(page.getByTestId('store-qr-lightbox')).toBeHidden();
    await page.getByTestId('personalization-panel-toggle').click();
    // 验证切换浅色/深色外观模式时 <meta name="theme-color"> 同步联动
    await page.getByRole('button', { name: /^(?:Dark|深色)$/i }).click();
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#111720');
    await page.getByRole('button', { name: /^(?:Light|浅色)$/i }).click();
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f8fafd');

    const posterTemplateTrigger = page.getByTestId('settings-poster-template');
    await expect(posterTemplateTrigger).toBeVisible();

    // FM-4：仅切换海报模板而不改动文案时，不触发 PUT /api/v1/admin/settings
    let posterTemplateOnlyPutCount = 0;
    const onPosterOnlyPut = (req: { url(): string; method(): string }) => {
      if (req.url().includes('/api/v1/admin/settings') && req.method() === 'PUT') {
        posterTemplateOnlyPutCount += 1;
      }
    };
    page.on('request', onPosterOnlyPut);
    await posterTemplateTrigger.click();
    await page.getByTestId('poster-template-dot-poster_ticket_pass').click();
    await page.getByTestId('poster-template-zoom-poster_ticket_pass').click();
    await expect(page.getByTestId('poster-template-lightbox')).toBeVisible();
    await page.getByTestId('poster-template-lightbox').locator('img').click();
    await expect(page.getByTestId('poster-template-lightbox')).toBeHidden();
    await page.getByTestId('poster-template-apply').click();
    await expect(posterTemplateTrigger).toHaveAttribute('data-template-id', 'poster_ticket_pass');
    await page.waitForTimeout(300);
    page.off('request', onPosterOnlyPut);
    expect(posterTemplateOnlyPutCount).toBe(0);

    // 仅展示 2 个随 i18n 变化的文本字段 + 「生成翻译译文」锁定保存 + 「查看译文海报」灯箱预览 + 退出切换 i18n 重进展示译文
    const posterLangSelect = page.locator('.ac-language-switcher select').first();
    const initialPosterAdminLang = await posterLangSelect.inputValue();
    if (initialPosterAdminLang !== 'zh-CN') {
      await posterLangSelect.selectOption('zh-CN');
    }
    const zhPosterSubtitle = `春季新品-${uniqueTag}`;
    const zhPosterFooter = `精选好物-${uniqueTag}\n扫码立即咨询`;
    await posterTemplateTrigger.click();
    await expect(page.getByTestId('poster-copy-locale-zh-CN')).toHaveCount(0);
    await expect(page.getByTestId('poster-copy-locale-en-US')).toHaveCount(0);
    await expect(page.getByTestId('poster-copy-reset-default')).toHaveCount(0);
    await expect(page.getByTestId('poster-picker-subtitle')).toBeVisible();
    await expect(page.getByTestId('poster-picker-footer')).toBeVisible();
    await page.getByTestId('poster-picker-subtitle').fill(zhPosterSubtitle);
    await page.getByTestId('poster-picker-footer').fill(zhPosterFooter);
    // 文案已修改但未翻译：保存锁定，点击仅 toast 提示且不发 PUT
    expect(
      process.env.EXPECT_GOOGLE_TRANSLATE,
      '海报文案修改后必须先翻译才能保存，需设置 EXPECT_GOOGLE_TRANSLATE=1',
    ).toBe('1');
    await expect(page.getByTestId('poster-template-apply')).toHaveAttribute('aria-disabled', 'true');
    // 文案已改未翻译时「查看译文海报」同样锁定
    await expect(page.getByTestId('poster-copy-view-translated')).toBeDisabled();
    let lockedPutSent = false;
    const onLockedPut = (req: { url(): string; method(): string }) => {
      if (req.url().includes('/api/v1/admin/settings') && req.method() === 'PUT') {
        lockedPutSent = true;
      }
    };
    page.on('request', onLockedPut);
    // aria-disabled="true" 仍允许真实用户点击触发 toast 提醒；Playwright 需用 force 绕过内建 disabled 拦截
    await page.getByTestId('poster-template-apply').click({ force: true });
    await expect(page.getByText(/请先点击|Generate translation/i).first()).toBeVisible();
    await page.waitForTimeout(300);
    page.off('request', onLockedPut);
    expect(lockedPutSent).toBe(false);
    let translatedEnSubtitle = `Spring Picks-${uniqueTag}`;
    let translatedEnFooter = `Curated selection-${uniqueTag}\nScan QR code now`;
    if (process.env.EXPECT_GOOGLE_TRANSLATE === '1') {
      const applyBtn = page.getByTestId('poster-template-apply');
      const generateBtn = page.getByTestId('poster-copy-generate-translation');
      await expect(generateBtn).toBeVisible();
      const translateResPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/settings/poster-copy/translate') &&
          res.request().method() === 'POST',
      );
      await generateBtn.click();
      await expect(applyBtn).toBeDisabled();
      const translateRes = await translateResPromise;
      expect(translateRes.status()).toBe(200);
      await expect(applyBtn).toBeEnabled();
      await expect(applyBtn).not.toHaveAttribute('aria-disabled', 'true');
      await expect(page.getByTestId('poster-copy-view-translated')).toBeEnabled();
      const translateBody = (await translateRes.json()) as {
        data?: {
          targetLocale?: string;
          subtitle?: string | null;
          footerText?: string | null;
        };
      };
      translatedEnSubtitle = translateBody.data?.subtitle?.trim() ?? '';
      translatedEnFooter = translateBody.data?.footerText?.trim() ?? '';
      expect(translatedEnSubtitle.length).toBeGreaterThan(0);
      expect(translatedEnFooter.length).toBeGreaterThan(0);
    }

    // 点击「查看译文海报」弹出译文海报全屏灯箱并关闭
    await page.getByTestId('poster-copy-view-translated').click();
    const translatedLightbox = page.getByTestId('poster-translated-lightbox');
    await expect(translatedLightbox).toBeVisible();
    await expect(
      translatedLightbox.locator('img[src^="data:image/png"]'),
    ).toBeVisible();
    await translatedLightbox.locator('img').click();
    await expect(translatedLightbox).toBeHidden();

    const [posterSaveRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/settings') &&
          res.request().method() === 'PUT',
      ),
      page.getByTestId('poster-template-apply').click(),
    ]);
    expect(posterSaveRes.status()).toBe(200);
    const posterSaveBody = (await posterSaveRes.json()) as {
      data?: {
        sharePosterSubtitle?: Record<string, string> | null;
        sharePosterFooterText?: Record<string, string> | null;
      };
    };
    const savedSubMap = posterSaveBody.data?.sharePosterSubtitle ?? {};
    const savedFootMap = posterSaveBody.data?.sharePosterFooterText ?? {};
    expect(savedSubMap['zh-CN']).toBe(zhPosterSubtitle);
    expect(savedFootMap['zh-CN']).toBe(zhPosterFooter);
    if (process.env.EXPECT_GOOGLE_TRANSLATE === '1') {
      expect(savedSubMap['en-US']).toBe(translatedEnSubtitle);
      expect(savedFootMap['en-US']).toBe(translatedEnFooter);
    }

    // 退出弹窗后外层切换 i18n 至 en-US，再进入海报模板页面确认 2 个框展示对应英文译文
    await posterLangSelect.selectOption('en-US');
    await posterTemplateTrigger.click();
    if (process.env.EXPECT_GOOGLE_TRANSLATE === '1') {
      await expect(page.getByTestId('poster-picker-subtitle')).toHaveValue(translatedEnSubtitle);
      await expect(page.getByTestId('poster-picker-footer')).toHaveValue(translatedEnFooter);
      await page.getByRole('dialog').getByRole('button', { name: /取消|Cancel/i }).last().click();
    }
    await posterLangSelect.selectOption('zh-CN');
    await posterTemplateTrigger.click();
    await expect(page.getByTestId('poster-picker-subtitle')).toHaveValue(zhPosterSubtitle);
    await expect(page.getByTestId('poster-picker-footer')).toHaveValue(zhPosterFooter);
    await page.getByRole('dialog').getByRole('button', { name: /取消|Cancel/i }).last().click();
    if (initialPosterAdminLang !== 'zh-CN') {
      await posterLangSelect.selectOption(initialPosterAdminLang);
    }

    const qrTemplateTrigger = page.getByTestId('settings-qr-template');
    await expect(qrTemplateTrigger).toBeVisible();
    const defaultQrTemplateId =
      (await qrTemplateTrigger.getAttribute('data-template-id')) ?? 'qr_liquid_fluid';
    await qrTemplateTrigger.click();
    await page.getByTestId('qr-template-dot-qr_dark_luxury').click();
    await page.getByTestId('qr-template-zoom-qr_dark_luxury').click();
    await expect(page.getByTestId('qr-template-lightbox')).toBeVisible();
    await page.getByTestId('qr-template-lightbox').locator('img').click();
    await expect(page.getByTestId('qr-template-lightbox')).toBeHidden();
    const qrSlideImgBeforeLang = page
      .getByTestId('qr-template-slide-qr_dark_luxury')
      .locator('img[src^="data:image/png"]');
    await expect(qrSlideImgBeforeLang).toBeVisible();
    const qrSrcBeforeLang = await qrSlideImgBeforeLang.getAttribute('src');
    await page.getByTestId('qr-template-apply').click();
    await expect(qrTemplateTrigger).toHaveAttribute('data-template-id', 'qr_dark_luxury');

    // FM-5：切换系统语言后重新打开店铺二维码模板弹窗，验证预览图随新语言重绘
    const adminLangSelect = page.locator('.ac-language-switcher select').first();
    const prevAdminLang = await adminLangSelect.inputValue();
    const swappedAdminLang = prevAdminLang === 'zh-CN' ? 'en-US' : 'zh-CN';
    await adminLangSelect.selectOption(swappedAdminLang);
    await qrTemplateTrigger.click();
    const qrSlideImgAfterLang = page
      .getByTestId('qr-template-slide-qr_dark_luxury')
      .locator('img[src^="data:image/png"]');
    await expect(qrSlideImgAfterLang).toBeVisible();
    const qrSrcAfterLang = await qrSlideImgAfterLang.getAttribute('src');
    expect(qrSrcAfterLang).toBeTruthy();
    expect(qrSrcAfterLang).not.toBe(qrSrcBeforeLang);
    await page.getByRole('dialog').getByRole('button', { name: /取消|Cancel/i }).last().click();
    await adminLangSelect.selectOption(prevAdminLang);

    // 回归验证：进入系统设置保存店铺表单后返回并刷新后台，不能因局部 PUT 缓存覆盖导致海报文案丢失
    await page.goto(`/${ADMIN_ENTRY_CODE}/settings`, { waitUntil: 'networkidle' });
    const [reSaveSettingsRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/settings') &&
          res.request().method() === 'PUT',
      ),
      page.locator('form button[type="submit"]').first().click(),
    ]);
    expect(reSaveSettingsRes.status()).toBe(200);
    await page.goto(`/${ADMIN_ENTRY_CODE}`, { waitUntil: 'networkidle' });
    await page.getByTestId('personalization-panel-toggle').click();
    await expect(page.getByTestId('settings-poster-template')).toHaveAttribute('data-template-id', 'poster_ticket_pass');
    await expect(page.getByTestId('settings-qr-template')).toHaveAttribute('data-template-id', 'qr_dark_luxury');
    const postRefreshLang = await page.locator('.ac-language-switcher select').first().inputValue();
    await page.getByTestId('settings-poster-template').click();
    await expect(page.getByTestId('poster-picker-subtitle')).toHaveValue(
      postRefreshLang === 'zh-CN' ? zhPosterSubtitle : translatedEnSubtitle,
    );
    await expect(page.getByTestId('poster-picker-footer')).toHaveValue(
      postRefreshLang === 'zh-CN' ? zhPosterFooter : translatedEnFooter,
    );
    await page.getByRole('dialog').getByRole('button', { name: /取消|Cancel/i }).last().click();

    // 验证公开接口及用户端 /settings 模板预览图片里的文本与 /feed 分享弹窗海报已随数据库更新
    const publicSettingsRes = await page.request.get('/api/v1/public/settings');
    expect(publicSettingsRes.status()).toBe(200);
    const publicSettingsPayload = (await publicSettingsRes.json()) as {
      data?: {
        sharePosterSubtitle?: string | Record<string, string> | null;
        sharePosterFooterText?: string | Record<string, string> | null;
      };
    };
    const resolvedPublicSub =
      typeof publicSettingsPayload.data?.sharePosterSubtitle === 'string'
        ? publicSettingsPayload.data.sharePosterSubtitle
        : Object.values(publicSettingsPayload.data?.sharePosterSubtitle ?? {}).join(' ');
    const resolvedPublicFoot =
      typeof publicSettingsPayload.data?.sharePosterFooterText === 'string'
        ? publicSettingsPayload.data.sharePosterFooterText
        : Object.values(publicSettingsPayload.data?.sharePosterFooterText ?? {}).join(' ');
    expect(resolvedPublicSub).toContain(zhPosterSubtitle);
    expect(resolvedPublicFoot).toContain(zhPosterFooter);
    if (translatedEnSubtitle) {
      expect(resolvedPublicSub).toContain(translatedEnSubtitle);
    }
    await page.goto('/settings', { waitUntil: 'networkidle' });
    await page.getByTestId('settings-poster-template').click();
    await expect(page.getByTestId('poster-template-apply')).toBeVisible();
    await expect(page.getByTestId('poster-picker-subtitle')).toHaveCount(0);
    await expect(page.getByTestId('poster-picker-footer')).toHaveCount(0);
    const updatedUserSlideImg = page
      .getByTestId('poster-template-slide-poster_dark_luxury')
      .locator('img[src^="data:image/png"]');
    await expect(updatedUserSlideImg).toBeVisible();
    const updatedUserSlideSrc = await updatedUserSlideImg.getAttribute('src');
    expect(updatedUserSlideSrc).toBeTruthy();
    expect(updatedUserSlideSrc).not.toBe(defaultUserSlideSrc);
    await page.getByRole('dialog').getByRole('button', { name: /取消|Cancel/i }).last().click();

    await page.goto('/feed', { waitUntil: 'networkidle' });
    const feedShareTrigger = page.locator('[data-testid^="store-album-share-"]').first();
    await expect(feedShareTrigger).toBeVisible();
    await feedShareTrigger.click();
    const sharePosterImgUpdated = page.getByTestId('share-poster-preview');
    await expect(sharePosterImgUpdated).toHaveAttribute('src', /^data:image\/png/);
    const updatedSharePosterSrc = await sharePosterImgUpdated.getAttribute('src');
    expect(updatedSharePosterSrc).toBeTruthy();
    await page
      .getByTestId('share-poster-dialog')
      .getByRole('button', { name: /Close|关闭/i })
      .first()
      .click();

    // 回到商家端清空当前 i18n 下 2 个海报文本输入框，验证双语同步还原默认闭环
    await page.goto(`/${ADMIN_ENTRY_CODE}`, { waitUntil: 'networkidle' });
    await page.getByTestId('personalization-panel-toggle').click();
    const cleanupLangSelect = page.locator('.ac-language-switcher select').first();
    const cleanupStartLang = await cleanupLangSelect.inputValue();
    await page.getByTestId('settings-poster-template').click();
    await page.getByTestId('poster-template-dot-poster_dark_luxury').click();
    await page.getByTestId('poster-picker-subtitle').fill('');
    await page.getByTestId('poster-picker-footer').fill('');
    const [posterResetRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/settings') &&
          res.request().method() === 'PUT',
      ),
      page.getByTestId('poster-template-apply').click(),
    ]);
    expect(posterResetRes.status()).toBe(200);
    const cleanupSiblingLang = cleanupStartLang === 'zh-CN' ? 'en-US' : 'zh-CN';
    await cleanupLangSelect.selectOption(cleanupSiblingLang);
    await page.getByTestId('settings-poster-template').click();
    await expect(page.getByTestId('poster-picker-subtitle')).toHaveValue('');
    await expect(page.getByTestId('poster-picker-footer')).toHaveValue('');
    await page.getByRole('dialog').getByRole('button', { name: /取消|Cancel/i }).last().click();
    await cleanupLangSelect.selectOption(cleanupStartLang);
    await page.getByTestId('settings-poster-template').click();
    await expect(page.getByTestId('poster-picker-subtitle')).toHaveValue('');
    await expect(page.getByTestId('poster-picker-footer')).toHaveValue('');
    await page.getByRole('dialog').getByRole('button', { name: /取消|Cancel/i }).last().click();
    await page.getByTestId('settings-qr-template').click();
    await page.getByTestId(`qr-template-dot-${defaultQrTemplateId}`).click();
    await page.getByTestId('qr-template-apply').click();
    await expect(page.getByTestId('settings-qr-template')).toHaveAttribute(
      'data-template-id',
      defaultQrTemplateId,
    );

    const clearedPublicRes = await page.request.get('/api/v1/public/settings');
    expect(clearedPublicRes.status()).toBe(200);
    const clearedPublicPayload = (await clearedPublicRes.json()) as {
      data?: { sharePosterSubtitle?: string | null; sharePosterFooterText?: string | null };
    };
    expect(clearedPublicPayload.data?.sharePosterSubtitle).toBeUndefined();
    expect(clearedPublicPayload.data?.sharePosterFooterText).toBeUndefined();
    await page.goto('/settings', { waitUntil: 'networkidle' });
    await page.getByTestId('settings-poster-template').click();
    const revertedUserSlideImg = page
      .getByTestId('poster-template-slide-poster_dark_luxury')
      .locator('img[src^="data:image/png"]');
    await expect(revertedUserSlideImg).toBeVisible();
    const revertedUserSlideSrc = await revertedUserSlideImg.getAttribute('src');
    expect(revertedUserSlideSrc).toBe(defaultUserSlideSrc);
    await page.getByRole('dialog').getByRole('button', { name: /取消|Cancel/i }).last().click();
    await page.goto('/feed', { waitUntil: 'networkidle' });
    await page.locator('[data-testid^="store-album-share-"]').first().click();
    const sharePosterImgReverted = page.getByTestId('share-poster-preview');
    await expect(sharePosterImgReverted).toHaveAttribute('src', /^data:image\/png/);
    const revertedSharePosterSrc = await sharePosterImgReverted.getAttribute('src');
    expect(revertedSharePosterSrc).not.toBe(updatedSharePosterSrc);
    await page
      .getByTestId('share-poster-dialog')
      .getByRole('button', { name: /Close|关闭/i })
      .first()
      .click();

    // 8. 已保存设备凭证访问 /login 自动跳过，清空缓存后重新登录
    await page.goto(`/${ADMIN_ENTRY_CODE}/login`, { waitUntil: 'networkidle' });
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/?$`));

    await page.evaluate(() => window.localStorage.clear());
    await page.goto(`/${ADMIN_ENTRY_CODE}/login`, { waitUntil: 'networkidle' });
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/login$`));
    await expect(page.locator('input[autocomplete="current-password"]')).toBeVisible();

    // 9. 短链 /to?code= 解析跳转
    if (shortUrlText) {
      const parsed = new URL(shortUrlText);
      await page.goto(`${parsed.pathname}${parsed.search}`, { waitUntil: 'networkidle' });
      await expect(page).toHaveURL(/\/albums\//);
    }

    tracker.assertClean();
  });

  test('03 - 502 维护全屏蒙版静态处理验证', async ({ page }) => {
    await page.route('**/api/v1/public/albums*', (route) =>
      route.fulfill({ status: 502, body: 'Bad Gateway' }),
    );
    await page.goto('/feed', { waitUntil: 'networkidle' });
    await expect(page.getByTestId('maintenance-overlay')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/系统正在维护中|System under maintenance/i)).toBeVisible();
  });

  test('04 - 回收站闭环：相册/商品/媒体删除、恢复强制归档与状态流转同步', async ({
    page,
  }, testInfo) => {
    test.setTimeout(150_000);
    const tracker = attachErrorTracker(page);
    const recycleTag = `${testInfo.project.name}-${Date.now()}`;
    const recycleAlbumTitle = `Recycle Album ${recycleTag}`;
    const recycleProductName = `Recycle Product ${recycleTag}`;
    const recycleMediaName = `recycle-${recycleTag}.png`;

    // 1. 登录商家端
    await page.goto(`/${ADMIN_ENTRY_CODE}/login`, { waitUntil: 'networkidle' });
    await page.locator('input[autocomplete="username"]').fill(ADMIN_EMAIL);
    await page.locator('input[autocomplete="current-password"]').fill(ADMIN_PASSWORD);
    const [loginRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/auth/login') &&
          res.request().method() === 'POST',
      ),
      page.locator('form button[type="submit"]').click(),
    ]);
    expect(loginRes.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/?$`));
    await page.waitForLoadState('networkidle');

    // 2. 相册：创建 -> 发布 -> 删除进回收站
    await page.goto(`/${ADMIN_ENTRY_CODE}/albums`, { waitUntil: 'networkidle' });
    const createAlbumCard = page.locator('#admin-album-create-form');
    await expect(createAlbumCard).toBeVisible();
    await createAlbumCard.locator('input').first().fill(recycleAlbumTitle);
    const [albumCreateRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/albums') &&
          res.request().method() === 'POST',
      ),
      createAlbumCard.locator('button[type="submit"]').click(),
    ]);
    expect(albumCreateRes.status()).toBe(201);

    const albumSearchInput = page.locator('[role="search"] input[type="search"]').first();
    await albumSearchInput.fill(recycleAlbumTitle);
    await page.locator('[role="search"] [data-slot="search-submit"]').first().click();

    const albumRow = page.locator('main ul > li', { hasText: recycleAlbumTitle }).first();
    await expect(albumRow).toBeVisible();
    const [albumPublishRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/albums/') &&
          res.url().endsWith('/publish') &&
          res.request().method() === 'POST',
      ),
      albumRow.getByRole('button', { name: /Publish|发布/i }).click(),
    ]);
    expect(albumPublishRes.status()).toBe(200);
    await expect(albumRow).toContainText(/published|已发布/i);

    await albumRow.getByRole('button', { name: /Delete|删除/i }).click();
    const [albumDeleteRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/albums/') &&
          res.request().method() === 'DELETE',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(albumDeleteRes.status()).toBe(200);
    await expect(page.locator('main ul > li', { hasText: recycleAlbumTitle })).toHaveCount(0);

    // 3. 商品：经由独立新增页创建 -> 回列表搜索 -> 发布 -> 删除进回收站
    await page.goto(`/${ADMIN_ENTRY_CODE}/products`, { waitUntil: 'networkidle' });
    const createProductForm = page.locator('#admin-product-create-form');
    await expect(createProductForm).toBeVisible();
    await createProductForm.locator('input').first().fill(recycleProductName);
    await createProductForm.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/products/new\\?name=`));

    const [prodCreateRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products') &&
          res.request().method() === 'POST',
      ),
      page.locator('form button[type="submit"]').first().click(),
    ]);
    expect(prodCreateRes.status()).toBe(201);
    await page.goto(`/${ADMIN_ENTRY_CODE}/products`, { waitUntil: 'networkidle' });

    const prodSearchInput = page.locator('[role="search"] input[type="search"]').first();
    await prodSearchInput.fill(recycleProductName);
    await page.locator('[role="search"] [data-slot="search-submit"]').first().click();

    const productRow = page.locator('main ul > li', { hasText: recycleProductName }).first();
    await expect(productRow).toBeVisible();
    const [prodPublishRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products/') &&
          res.url().endsWith('/publish') &&
          res.request().method() === 'POST',
      ),
      productRow.getByRole('button', { name: /Publish|发布/i }).click(),
    ]);
    expect(prodPublishRes.status()).toBe(200);
    await expect(productRow).toContainText(/published|已发布/i);

    await productRow.getByRole('button', { name: /Delete|删除/i }).click();
    const [prodDeleteRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products/') &&
          res.request().method() === 'DELETE',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(prodDeleteRes.status()).toBe(200);
    await expect(page.locator('main ul > li', { hasText: recycleProductName })).toHaveCount(0);

    // 4. 媒体：上传图片 -> 删除进回收站
    await page.goto(`/${ADMIN_ENTRY_CODE}/media`, { waitUntil: 'networkidle' });
    const [generatedMedia] = uploadFiles(testInfo, 1, `-rec-${recycleTag}`);
    const sortSelect = page.locator('main select:not([data-testid="pagination-page-size"])').nth(2);
    await sortSelect.selectOption('newest');
    await page.locator('input[type="file"]').first().setInputFiles({
      ...generatedMedia,
      name: recycleMediaName,
    });
    const mediaRow = page
      .locator('main ul > li', { hasText: recycleMediaName })
      .filter({ has: page.getByRole('button', { name: /Delete|删除/i }) })
      .first();
    await expect(mediaRow).toBeVisible({ timeout: 25_000 });
    await expect(mediaRow).toContainText(/published|已发布/i);
    await mediaRow.getByRole('button', { name: /Delete|删除/i }).click();
    const [mediaDeleteRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/media/') &&
          res.request().method() === 'DELETE',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(mediaDeleteRes.status()).toBe(200);
    await expect(
      page
        .locator('main ul > li', { hasText: recycleMediaName })
        .filter({ has: page.getByRole('button', { name: /Delete|删除/i }) }),
    ).toHaveCount(0);

    // 5. 回收站恢复：验证任何类型条目恢复后均强制转为 archived（已归档）
    await page.goto(`/${ADMIN_ENTRY_CODE}/recycle-bin`, { waitUntil: 'networkidle' });
    const pwaBanner = page.getByTestId('pwa-install-banner');
    if (await pwaBanner.isVisible().catch(() => false)) {
      const dismissBtn = pwaBanner.getByRole('button').last();
      if (await dismissBtn.isVisible().catch(() => false)) {
        await dismissBtn.click();
      }
    }
    const binSearchInput = page.locator('[role="search"] input[type="search"]').first();
    const binSearchBtn = page.locator('[role="search"] button').first();

    for (const targetName of [recycleAlbumTitle, recycleProductName, recycleMediaName]) {
      await binSearchInput.fill(targetName);
      await binSearchBtn.click();
      await expect(page.locator('main ul > li')).toHaveCount(1);
      const binRow = page.locator('main ul > li', { hasText: targetName }).first();
      await expect(binRow).toBeVisible();
      const [restoreRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/admin/storage/recycle-bin/') &&
            res.url().endsWith('/restore') &&
            res.request().method() === 'POST',
        ),
        binRow.getByRole('button', { name: /Restore|恢复/i }).click(),
      ]);
      expect(restoreRes.status()).toBe(200);
      const restoreBody = (await restoreRes.json()) as { data?: { status?: string } };
      expect(restoreBody.data?.status).toBe('archived');
      await expect(page.locator('main ul > li', { hasText: targetName })).toHaveCount(0);
    }

    // 6. 回到各资源列表验证状态强制为已归档，且后续状态流转同步
    // 6a. 相册列表：archived -> draft -> published
    await page.goto(`/${ADMIN_ENTRY_CODE}/albums`, { waitUntil: 'networkidle' });
    const albumFilterToggle = page.locator('[data-slot="filter-toggle"]').first();
    if (await albumFilterToggle.isVisible().catch(() => false)) {
      await albumFilterToggle.click();
    }
    await page.locator('[role="search"] input[type="search"]').first().fill(recycleAlbumTitle);
    await page.locator('main select:not([data-testid="pagination-page-size"])').first().selectOption('archived');
    const restoredAlbumRow = page.locator('main ul > li', { hasText: recycleAlbumTitle }).first();
    await expect(restoredAlbumRow).toBeVisible();
    await expect(restoredAlbumRow).toContainText(/archived|已归档/i);

    const [albumToDraftRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/albums/') &&
          res.url().endsWith('/draft') &&
          res.request().method() === 'POST',
      ),
      restoredAlbumRow.getByRole('button', { name: /Move to draft|转为草稿/i }).click(),
    ]);
    expect(albumToDraftRes.status()).toBe(200);
    await page.locator('main select:not([data-testid="pagination-page-size"])').first().selectOption('draft');
    const draftAlbumRow = page.locator('main ul > li', { hasText: recycleAlbumTitle }).first();
    await expect(draftAlbumRow).toBeVisible();
    await expect(draftAlbumRow).toContainText(/draft|草稿/i);

    // 6b. 商品列表：archived -> draft
    await page.goto(`/${ADMIN_ENTRY_CODE}/products`, { waitUntil: 'networkidle' });
    await page.locator('[role="search"] input[type="search"]').first().fill(recycleProductName);
    await page.locator('[role="search"] [data-slot="search-submit"]').first().click();
    const restoredProductRow = page.locator('main ul > li', { hasText: recycleProductName }).first();
    await expect(restoredProductRow).toBeVisible();
    await expect(restoredProductRow).toContainText(/archived|已归档/i);

    const [prodToDraftRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products/') &&
          res.url().endsWith('/draft') &&
          res.request().method() === 'POST',
      ),
      restoredProductRow.getByRole('button', { name: /Move to draft|转为草稿/i }).click(),
    ]);
    expect(prodToDraftRes.status()).toBe(200);
    await expect(restoredProductRow).toContainText(/draft|草稿/i);

    // 6c. 媒体库列表：筛选 archived 并按最新排序，验证媒体状态已强制转为已归档
    await page.goto(`/${ADMIN_ENTRY_CODE}/media`, { waitUntil: 'networkidle' });
    await page.locator('main select:not([data-testid="pagination-page-size"])').nth(1).selectOption('archived');
    await page.locator('main select:not([data-testid="pagination-page-size"])').nth(2).selectOption('newest');
    const restoredMediaRow = page.locator('main ul > li', { hasText: recycleMediaName }).first();
    await expect(restoredMediaRow).toBeVisible();
    await expect(restoredMediaRow).toContainText(/archived|已归档/i);

    tracker.assertClean();
  });

  test('05 - 相册分享路径与状态闭环：草稿限制、公开短链生效、归档后短链拦截与私密链接吊销/兑换', async ({
    page,
    browser,
  }) => {
    test.setTimeout(150_000);
    const tracker = attachErrorTracker(page);
    const shareTag = Date.now().toString(36);
    const shareAlbumTitle = `Share Lifecycle ${shareTag}`;

    await page.goto(`/${ADMIN_ENTRY_CODE}/login`, { waitUntil: 'networkidle' });
    await page.locator('input[autocomplete="username"]').fill(ADMIN_EMAIL);
    await page.locator('input[autocomplete="current-password"]').fill(ADMIN_PASSWORD);
    const [loginRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/auth/login') &&
          res.request().method() === 'POST',
      ),
      page.locator('form button[type="submit"]').click(),
    ]);
    expect(loginRes.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY_CODE}/?$`));
    await page.waitForLoadState('networkidle');

    // 1. 创建草稿相册，验证草稿状态分享按钮置灰禁用
    await page.goto(`/${ADMIN_ENTRY_CODE}/albums`, { waitUntil: 'networkidle' });
    await page.locator('#admin-album-create-form input').first().fill(shareAlbumTitle);
    const [createRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().endsWith('/api/v1/admin/albums') &&
          res.request().method() === 'POST',
      ),
      page.locator('#admin-album-create-form button[type="submit"]').click(),
    ]);
    expect(createRes.status()).toBe(201);
    const albumRow = page.locator('main ul > li', { hasText: shareAlbumTitle }).first();
    await expect(albumRow).toBeVisible();
    await expect(albumRow.getByRole('button', { name: /^Share$|^分享$/i })).toBeDisabled();

    // 2. 发布相册后，分享按钮出现，生成短链并验证短链可正常跳转访问
    const [publishRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/albums/') &&
          res.url().endsWith('/publish') &&
          res.request().method() === 'POST',
      ),
      albumRow.getByRole('button', { name: /Publish|发布/i }).click(),
    ]);
    expect(publishRes.status()).toBe(200);
    const shareBtn = albumRow.getByRole('button', { name: /^Share$|^分享$/i });
    await expect(shareBtn).toBeVisible();
    await shareBtn.click();

    const dialog = page.getByTestId('share-poster-dialog');
    await expect(dialog).toBeVisible();
    const shortUrlCodeEl = dialog.locator('code').first();
    await expect(shortUrlCodeEl).toBeVisible({ timeout: 10_000 });
    const shortUrlText = (await shortUrlCodeEl.innerText()).trim();
    const parsedShortUrl = new URL(shortUrlText);
    const shortPath = `${parsedShortUrl.pathname}${parsedShortUrl.search}`;
    const shortCode =
      parsedShortUrl.searchParams.get('code') ??
      parsedShortUrl.pathname.split('/').pop() ??
      '';
    expect(shortCode.length).toBeGreaterThanOrEqual(6);
    await dialog.getByRole('button', { name: /Close|关闭/i }).click();
    await expect(dialog).toBeHidden();

    await page.goto(shortPath, { waitUntil: 'networkidle' });
    await completeOnboardingDrawerIfVisible(page);
    await dismissCookieBannerIfVisible(page);
    await expect(page).toHaveURL(/\/albums\/.+\?entry=share/);
    await expect(page.locator('nav[data-tab-count]')).toHaveCount(0);
    await expect(page.getByTestId('share-enter-store-fab')).toBeVisible();
    await expect(page.locator('main')).toContainText(shareAlbumTitle);

    // 私域聊天预览爬虫 UA：公开相册输出动态 OG 封面，私密/未开放返回 404 且零泄露
    const publicAlbumSlug = new URL(page.url()).pathname.split('/').pop() ?? '';
    const ogPublicRes = await page.request.get(`/albums/${encodeURIComponent(publicAlbumSlug)}`, {
      headers: {
        'user-agent': 'WhatsApp/2.23.0',
        'accept-language': 'en-US',
      },
    });
    expect(ogPublicRes.status()).toBe(200);
    expect(ogPublicRes.headers()['x-robots-tag']).toContain('noindex');
    const ogPublicHtml = await ogPublicRes.text();
    expect(ogPublicHtml).toContain('property="og:title"');
    expect(ogPublicHtml).toContain(shareAlbumTitle);

    // 3. 回到商家端归档该相册（触发二次确认弹窗），验证归档后分享按钮隐藏且原短链被拦截
    await page.goto(`/${ADMIN_ENTRY_CODE}/albums`, { waitUntil: 'networkidle' });
    const publishedRow = page.locator('main ul > li', { hasText: shareAlbumTitle }).first();
    await expect(publishedRow).toBeVisible();
    await publishedRow.getByRole('button', { name: /Archive|归档/i }).click();
    const [archiveRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/albums/') &&
          res.url().endsWith('/archive') &&
          res.request().method() === 'POST',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(archiveRes.status()).toBe(200);
    await expect(publishedRow).toContainText(/archived|已归档/i);
    await expect(publishedRow.getByRole('button', { name: /^Share$|^分享$/i })).toBeDisabled();

    const apiResolveRes = await page.request.get(
      `/api/v1/public/short-links/${encodeURIComponent(shortCode)}`,
    );
    expect(apiResolveRes.status()).toBe(404);
    await page.goto(shortPath, { waitUntil: 'networkidle' });
    await expect(page).toHaveURL(/\/unavailable/);
    await expect(page.locator('main')).toContainText(
      /相册未开放，请联系站长|Album is not available/i,
    );

    // 4. 私密相册：通过接口创建已发布私密相册，验证列表展示带锁头的「私密分享」按钮并弹窗配置
    const privateAlbumTitle = `Private Share ${shareTag}`;
    const privateAlbumTitle2 = `PrivateShare2-${shareTag}`;
    const privateAlbumIds = await page.evaluate(
      async ({ name1, name2 }) => {
        const createAndPublish = async (title: string) => {
          const res = await fetch('/api/v1/admin/albums', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              title,
              description: '',
              visibility: 'private',
              allowComments: false,
              allowDownload: false,
            }),
          });
          if (!res.ok) throw new Error(`Create private album failed: ${res.status}`);
          const created = (await res.json()) as { data: { id: string } };
          const pubRes = await fetch(
            `/api/v1/admin/albums/${created.data.id}/publish`,
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ notifyMode: 'silent' }),
            },
          );
          if (!pubRes.ok) {
            throw new Error(`Publish private album failed: ${pubRes.status}`);
          }
          return created.data.id;
        };
        const firstId = await createAndPublish(name1);
        const secondId = await createAndPublish(name2);
        return { firstId, secondId };
      },
      { name1: privateAlbumTitle, name2: privateAlbumTitle2 },
    );

    const secondShareUrl = await page.evaluate(async (albumId) => {
      const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
      const res = await fetch(`/api/v1/admin/albums/${albumId}/share-links`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expiresAt }),
      });
      if (!res.ok) throw new Error(`Create second share failed: ${res.status}`);
      const payload = (await res.json()) as { data: { url: string } };
      return payload.data.url;
    }, privateAlbumIds.secondId);

    await page.goto(`/${ADMIN_ENTRY_CODE}/albums`, { waitUntil: 'networkidle' });
    const privateRow = page.locator('main ul > li', { hasText: privateAlbumTitle }).first();
    await expect(privateRow).toBeVisible();
    const privateShareBtn = privateRow.getByRole('button', { name: /Private share|私密分享/i });
    await expect(privateShareBtn).toBeEnabled();
    await privateShareBtn.click();

    const privateDialog = page.getByTestId('private-share-dialog');
    await expect(privateDialog).toBeVisible();
    const daysInput = privateDialog.getByTestId('private-share-days-input');
    await expect(daysInput).toBeVisible();
    await expect(daysInput).toBeEnabled();
    await expect(daysInput).toHaveValue('7');
    await daysInput.fill('14');
    const [createShareRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/share-links') &&
          res.request().method() === 'POST',
      ),
      privateDialog.locator('form button[type="submit"]').click(),
    ]);
    expect(createShareRes.status()).toBe(201);
    const createdShareUrl = (await privateDialog.locator('code').first().innerText()).trim();
    const createdParsed = new URL(createdShareUrl);
    const createdShortPath = `${createdParsed.pathname}${createdParsed.search}`;

    // 4a. 吊销刚刚创建的私密分享链接（触发二次确认），验证短链实时返回 404
    await privateDialog.getByRole('button', { name: /Revoke|吊销/i }).first().click();
    const [revokeShareRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/share-links/') &&
          res.request().method() === 'DELETE',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(revokeShareRes.status()).toBe(200);
    const revokedApiRes = await page.request.get(
      `/api/v1/public/short-links/${encodeURIComponent(createdParsed.searchParams.get('code') ?? '')}`,
    );
    expect(revokedApiRes.status()).toBe(404);

    // 4b. 生成带密码的一次性私密分享链接，在独立访客上下文验证已吊销链接降级页 + 新链接兑换访问
    const sharePassword = `Priv${shareTag}Pwd!`;
    await privateDialog.locator('input[type="password"]').fill(sharePassword);
    const [createPwdShareRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/share-links') &&
          res.request().method() === 'POST',
      ),
      privateDialog.locator('form button[type="submit"]').click(),
    ]);
    expect(createPwdShareRes.status()).toBe(201);
    const pwdShareUrl = (await privateDialog.locator('code').first().innerText()).trim();
    const pwdParsed = new URL(pwdShareUrl);
    const pwdShortPath = `${pwdParsed.pathname}${pwdParsed.search}`;

    const visitorContext = await browser.newContext({ serviceWorkers: 'block' });
    const visitorPage = await visitorContext.newPage();
    try {
      await visitorPage.goto(createdShortPath, { waitUntil: 'networkidle' });
      await expect(visitorPage).toHaveURL(/\/unavailable/);
      await expect(visitorPage.locator('main')).toContainText(
        /相册未开放，请联系站长|Album is not available/i,
      );
      await expect(visitorPage.getByTestId('share-enter-store-fab')).toBeVisible();
      await expect(visitorPage.locator('nav[data-tab-count]')).toHaveCount(0);

      await visitorPage.goto(pwdShortPath, { waitUntil: 'networkidle' });
      await visitorPage.waitForURL(/\/shares\//, { timeout: 10_000 });
      await expect(visitorPage.getByTestId('share-enter-store-fab')).toBeVisible();
      await expect(visitorPage.locator('nav[data-tab-count]')).toHaveCount(0);
      await completeOnboardingDrawerIfVisible(visitorPage, `PrivVisitor-${shareTag}`);
      await dismissCookieBannerIfVisible(visitorPage);
      await visitorPage.locator('main input[type="password"]').fill(sharePassword);
      const [accessRes] = await Promise.all([
        visitorPage.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/public/share-link-access') &&
            res.request().method() === 'POST',
        ),
        visitorPage.getByRole('button', { name: /Open album|打开相册/i }).click(),
      ]);
      expect(accessRes.status()).toBe(200);
      await visitorPage.waitForURL(/\/albums\/.+\?entry=share/, { timeout: 10_000 });
      await expect(visitorPage.locator('main')).toContainText(privateAlbumTitle);
      await expect(visitorPage.locator('nav[data-tab-count]')).toHaveCount(0);
      await expect(visitorPage.getByTestId('share-enter-store-fab')).toBeVisible();

      // 站内访问（不带 ?entry=share）仍保留底部导航栏；点击右下角常驻圆形入口跳转根 URL
      const unlockedAlbumPathname = new URL(visitorPage.url()).pathname;
      await visitorPage.goto(unlockedAlbumPathname, { waitUntil: 'networkidle' });
      await expect(visitorPage.locator('nav[data-tab-count]')).toHaveCount(1);
      // 4c. 多相册会话 Cookie 隔离：同一访客上下文解锁第二本私密相册后，第一本私密相册仍保持可访问
      const secondParsed = new URL(secondShareUrl);
      await visitorPage.goto(`${secondParsed.pathname}${secondParsed.search}`, {
        waitUntil: 'networkidle',
      });
      await visitorPage.waitForURL(/\/shares\//, { timeout: 10_000 });
      await visitorPage.getByRole('button', { name: /Open album|打开相册/i }).click();
      await visitorPage.waitForURL(/\/albums\/.+\?entry=share/, { timeout: 10_000 });
      await expect(visitorPage.locator('main')).toContainText(privateAlbumTitle2);

      await visitorPage.goto(unlockedAlbumPathname, { waitUntil: 'networkidle' });
      await expect(visitorPage.locator('main')).toContainText(privateAlbumTitle);

      await visitorPage.goto(`${unlockedAlbumPathname}?entry=share`, {
        waitUntil: 'networkidle',
      });
      await expect(visitorPage.locator('nav[data-tab-count]')).toHaveCount(0);
      await visitorPage.getByTestId('share-enter-store-fab').click();
      await expect(visitorPage).toHaveURL(/\/$/);
      await expect(visitorPage.locator('nav[data-tab-count]')).toHaveCount(1);

      // 4d. 编辑页将私密相册切为公开时弹出永久吊销确认并永久吊销既有会话（切回私密亦不复活）
      await page.goto(`/${ADMIN_ENTRY_CODE}/albums/${privateAlbumIds.firstId}`, {
        waitUntil: 'networkidle',
      });
      await page.locator('select').nth(0).selectOption('public');
      await page.locator('form button[type="submit"]').click();
      await expect(page.getByTestId('confirm-dialog-confirm')).toBeVisible();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(`/api/v1/admin/albums/${privateAlbumIds.firstId}`) &&
            res.request().method() === 'PATCH',
        ),
        page.getByTestId('confirm-dialog-confirm').click(),
      ]);
      await page.locator('select').nth(0).selectOption('private');
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(`/api/v1/admin/albums/${privateAlbumIds.firstId}`) &&
            res.request().method() === 'PATCH',
        ),
        page.locator('form button[type="submit"]').click(),
      ]);

      await visitorPage.goto(unlockedAlbumPathname, { waitUntil: 'networkidle' });
      await expect(visitorPage.locator('main')).not.toContainText(privateAlbumTitle);
    } finally {
      await visitorPage.close().catch(() => {});
      await visitorContext.close();
    }

    tracker.assertClean();
  });

  test('06 - 订单生命周期闭环：下单、登记付款、撤销付款、接单与二次确认', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tracker = attachErrorTracker(page);
    const orderTag = Date.now().toString(36);
    const customerName = `OrderUser-${orderTag}`;

    // 1. 登录商家端
    await page.goto(`/${ADMIN_ENTRY_CODE}/login`, { waitUntil: 'networkidle' });
    await page.locator('input[autocomplete="username"]').fill(ADMIN_EMAIL);
    await page.locator('input[autocomplete="current-password"]').fill(ADMIN_PASSWORD);
    const [loginRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/auth/login') &&
          res.request().method() === 'POST',
      ),
      page.locator('form button[type="submit"]').click(),
    ]);
    expect(loginRes.status()).toBe(200);

    // 2. 创建优惠券并从公开目录取一个可下单商品提交带优惠券的公开订单
    const couponCode = `SAVE20_${orderTag.toUpperCase()}`;
    const { orderId, productId: orderProductId } = await page.evaluate(
      async ({ custName, code }) => {
        const startsAt = new Date(Date.now() - 60_000).toISOString();
        const expiresAt = new Date(Date.now() + 24 * 3600_000).toISOString();
        const couponRes = await fetch('/api/v1/admin/coupons', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            code,
            discountType: 'percentage',
            discountValue: 2000,
            currency: 'AUD',
            startsAt,
            expiresAt,
          }),
        });
        if (!couponRes.ok) throw new Error(`Create coupon failed: ${couponRes.status}`);

        const catalogRes = await fetch('/api/v1/public/products');
        if (!catalogRes.ok) throw new Error(`Load public products failed: ${catalogRes.status}`);
        const catalogBody = (await catalogRes.json()) as {
          data?:
            | Array<{ id: string; priceAmount?: number | null }>
            | { items?: Array<{ id: string; priceAmount?: number | null }> };
        };
        const items = Array.isArray(catalogBody.data)
          ? catalogBody.data
          : (catalogBody.data?.items ?? []);
        let targetProduct = items.find(
          (item) => typeof item.priceAmount === 'number' && item.priceAmount > 0,
        );
        if (!targetProduct) {
          const pRes = await fetch('/api/v1/admin/products', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              name: `OrderSeedProd-${Date.now().toString(36)}`,
              priceAmount: 2500,
              currency: 'AUD',
            }),
          });
          if (!pRes.ok) throw new Error(`Create seed product failed: ${pRes.status}`);
          const pCreated = (await pRes.json()) as { data: { id: string } };
          await fetch(`/api/v1/admin/products/${pCreated.data.id}/publish`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ notifyMode: 'silent' }),
          });
          const aRes = await fetch('/api/v1/admin/albums', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              title: `OrderSeedAlbum-${Date.now().toString(36)}`,
              visibility: 'public',
            }),
          });
          if (!aRes.ok) throw new Error(`Create seed album failed: ${aRes.status}`);
          const aCreated = (await aRes.json()) as { data: { id: string } };
          const itemsRes = await fetch(`/api/v1/admin/albums/${aCreated.data.id}/items`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify([
              { itemType: 'product', productId: pCreated.data.id, sortOrder: 0 },
            ]),
          });
          if (!itemsRes.ok) throw new Error(`Attach seed product failed: ${itemsRes.status}`);
          await fetch(`/api/v1/admin/albums/${aCreated.data.id}/publish`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ notifyMode: 'silent' }),
          });
          targetProduct = { id: pCreated.data.id, priceAmount: 2500 };
        }

        const res = await fetch('/api/v1/public/orders', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: custName,
            contact: 'order-e2e@example.com',
            consent: true,
            couponCode: code,
            idempotencyKey: crypto.randomUUID(),
            items: [{ productId: targetProduct.id, quantity: 1 }],
          }),
        });
        if (!res.ok) throw new Error(`Create public order failed: ${res.status}`);
        const body = (await res.json()) as { data: { id: string } };
        return { orderId: body.data.id, productId: targetProduct.id };
      },
      { custName: customerName, code: couponCode },
    );

    await page.goto(`/orders/${orderId}`, { waitUntil: 'networkidle' });
    await completeOnboardingDrawerIfVisible(page);
    await dismissCookieBannerIfVisible(page);
    await expect(page.locator('main')).toContainText(/Unpaid|待付款/i);
    await expect(page.getByTestId('order-discount-formula')).toContainText(
      /-\s*.+\(20%\)\s*=\s*.+/,
    );

    // 3. 商家端订单页：登记现金付款（二次确认）-> 验证取消按钮隐藏 -> 撤销付款（二次确认）-> 接单（二次确认）
    await page.goto(`/${ADMIN_ENTRY_CODE}/orders`, { waitUntil: 'networkidle' });
    await page.locator('[role="search"] input[type="search"]').first().fill(customerName);
    await page.locator('[role="search"] [data-slot="search-submit"]').first().click();

    const orderRow = page.locator('main ul > li', { hasText: customerName }).first();
    await expect(orderRow).toBeVisible();
    await expect(orderRow).toContainText(/Unpaid|待付款/i);

    // 3a. 登记现金付款
    await orderRow.getByRole('button', { name: /Register cash payment|登记线下收款/i }).click();
    const [cashPaidRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/admin/orders/${orderId}/cash-payment`) &&
          res.request().method() === 'POST',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(cashPaidRes.status()).toBe(200);
    await expect(orderRow).toContainText(/Paid|已付款/i);
    await expect(orderRow.getByRole('button', { name: /^Cancel$|^取消$/i })).toHaveCount(0);

    // 3b. 撤销现金付款
    await orderRow.getByRole('button', { name: /Revoke payment|撤销付款/i }).click();
    const [revokeRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/admin/orders/${orderId}/cash-payment`) &&
          res.request().method() === 'DELETE',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(revokeRes.status()).toBe(200);
    await expect(orderRow).toContainText(/Unpaid|待付款/i);
    await expect(orderRow.getByRole('button', { name: /^Cancel$|^取消$/i })).toBeVisible();

    // 3c. 接单（高频流程，直接流转无需二次确认）
    const [acceptRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/admin/orders/${orderId}`) &&
          res.request().method() === 'PATCH',
      ),
      orderRow.getByRole('button', { name: /Accept|接单/i }).click(),
    ]);
    expect(acceptRes.status()).toBe(200);
    await expect(orderRow).toContainText(/Accepted|已接单/i);

    // 4. 回到用户端支付状态页验证状态同步
    await page.goto(`/orders/${orderId}`, { waitUntil: 'networkidle' });
    await expect(page.locator('main')).toContainText(/Unpaid|待付款/i);

    // 5a. 优惠券永久删除（二次确认弹窗）
    await page.goto(`/${ADMIN_ENTRY_CODE}/orders`, { waitUntil: 'networkidle' });
    await page.getByRole('tab', { name: /Coupons|优惠券/i }).click();
    const couponRow = page.locator('main ul > li', { hasText: couponCode }).first();
    await expect(couponRow).toBeVisible();
    await couponRow.getByRole('button', { name: /Delete|删除/i }).click();
    const [delCouponRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/coupons/') &&
          res.request().method() === 'DELETE',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(delCouponRes.status()).toBe(200);
    await expect(page.locator('main ul > li', { hasText: couponCode })).toHaveCount(0);

    // 5. 补充：取消订单（二次确认 + 用户端取消提示）与动态流快捷接单（直行无弹窗）
    const cancelCustomerName = `CancelUser-${orderTag}`;
    const feedCustomerName = `FeedUser-${orderTag}`;
    const [cancelOrderId, feedOrderId] = await page.evaluate(
      async ({ cancelName, feedName, fallbackProductId }) => {
        const catalogRes = await fetch('/api/v1/public/products');
        const catalogBody = (await catalogRes.json()) as {
          data?: Array<{ id: string; priceAmount?: number | null }> | { items?: Array<{ id: string; priceAmount?: number | null }> };
        };
        const items = Array.isArray(catalogBody.data)
          ? catalogBody.data
          : (catalogBody.data?.items ?? []);
        const targetProduct =
          items.find(
            (item) => typeof item.priceAmount === 'number' && item.priceAmount > 0,
          ) ?? (fallbackProductId ? { id: fallbackProductId, priceAmount: 2500 } : undefined);
        if (!targetProduct) throw new Error('No purchasable product found');
        const placeOrder = async (name: string) => {
          const res = await fetch('/api/v1/public/orders', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              name,
              contact: `${name.toLowerCase()}@example.com`,
              consent: true,
              idempotencyKey: crypto.randomUUID(),
              items: [{ productId: targetProduct.id, quantity: 1 }],
            }),
          });
          if (!res.ok) throw new Error(`Create order failed: ${res.status}`);
          const body = (await res.json()) as { data: { id: string } };
          return body.data.id;
        };
        return [await placeOrder(cancelName), await placeOrder(feedName)];
      },
      { cancelName: cancelCustomerName, feedName: feedCustomerName, fallbackProductId: orderProductId },
    );

    await page.goto(`/${ADMIN_ENTRY_CODE}/orders`, { waitUntil: 'networkidle' });
    await page.locator('[role="search"] input[type="search"]').first().fill(cancelCustomerName);
    await page.locator('[role="search"] [data-slot="search-submit"]').first().click();
    const cancelRow = page.locator('main ul > li', { hasText: cancelCustomerName }).first();
    await expect(cancelRow).toBeVisible();
    await cancelRow.getByRole('button', { name: /^Cancel$|^取消$/i }).click();
    const [cancelRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/admin/orders/${cancelOrderId}`) &&
          res.request().method() === 'PATCH',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(cancelRes.status()).toBe(200);
    await expect(cancelRow).toContainText(/Cancelled|已取消/i);

    await page.goto(`/orders/${cancelOrderId}`, { waitUntil: 'networkidle' });
    await expect(page.locator('main')).toContainText(/cancelled|已取消/i);

    await page.goto(`/${ADMIN_ENTRY_CODE}/feed`, { waitUntil: 'networkidle' });
    const feedOrderCard = page
      .locator('main [data-slot="card"], main div.flex.flex-col', {
        hasText: feedCustomerName,
      })
      .filter({
        has: page.getByRole('button', { name: /Accept|接单/i }),
      })
      .last();
    await expect(feedOrderCard).toBeVisible();
    const [feedAcceptRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/admin/orders/${feedOrderId}`) &&
          res.request().method() === 'PATCH',
      ),
      feedOrderCard.getByRole('button', { name: /Accept|接单/i }).click(),
    ]);
    expect(feedAcceptRes.status()).toBe(200);

    tracker.assertClean();
  });

  test('07 - 商品单个归档、批量上下架、批量改价应用与回滚闭环', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tracker = attachErrorTracker(page);
    const batchTag = Date.now().toString(36);
    const prodA = `BatchA-${batchTag}`;
    const prodB = `BatchB-${batchTag}`;

    await page.goto(`/${ADMIN_ENTRY_CODE}/login`, { waitUntil: 'networkidle' });
    await page.locator('input[autocomplete="username"]').fill(ADMIN_EMAIL);
    await page.locator('input[autocomplete="current-password"]').fill(ADMIN_PASSWORD);
    const [loginRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/auth/login') &&
          res.request().method() === 'POST',
      ),
      page.locator('form button[type="submit"]').click(),
    ]);
    expect(loginRes.status()).toBe(200);

    await page.evaluate(async ([nameA, nameB]) => {
      for (const name of [nameA, nameB]) {
        const res = await fetch('/api/v1/admin/products', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name,
            priceAmount: 2000,
            currency: 'AUD',
          }),
        });
        if (!res.ok) throw new Error(`Create batch product failed: ${res.status}`);
        const created = (await res.json()) as { data: { id: string } };
        const pubRes = await fetch(`/api/v1/admin/products/${created.data.id}/publish`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ notifyMode: 'silent' }),
        });
        if (!pubRes.ok) throw new Error(`Publish batch product failed: ${pubRes.status}`);
      }
    }, [prodA, prodB]);

    await page.goto(`/${ADMIN_ENTRY_CODE}/products`, { waitUntil: 'networkidle' });
    await page.locator('[role="search"] input[type="search"]').first().fill(batchTag);
    await page.locator('[role="search"] [data-slot="search-submit"]').first().click();

    const rowA = page.locator('main ul > li', { hasText: prodA }).first();
    const rowB = page.locator('main ul > li', { hasText: prodB }).first();
    await expect(rowA).toBeVisible();
    await expect(rowB).toBeVisible();

    // 1. 单个商品归档（高频直行无弹窗）-> 转为草稿 -> 重新发布
    const [archiveRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products/') &&
          res.url().endsWith('/archive') &&
          res.request().method() === 'POST',
      ),
      rowA.getByRole('button', { name: /Archive|归档/i }).click(),
    ]);
    expect(archiveRes.status()).toBe(200);
    await expect(rowA).toContainText(/archived|已归档/i);

    const [toDraftRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products/') &&
          res.url().endsWith('/draft') &&
          res.request().method() === 'POST',
      ),
      rowA.getByRole('button', { name: /Move to draft|转为草稿/i }).click(),
    ]);
    expect(toDraftRes.status()).toBe(200);

    const [rePubRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products/') &&
          res.url().endsWith('/publish') &&
          res.request().method() === 'POST',
      ),
      rowA.getByRole('button', { name: /Publish|发布/i }).click(),
    ]);
    expect(rePubRes.status()).toBe(200);

    // 2. 勾选两个商品：批量下架（二次确认）-> 再勾选：批量上架（二次确认）
    await rowA.locator('input[type="checkbox"]').check();
    await rowB.locator('input[type="checkbox"]').check();
    await page.getByRole('button', { name: /Take selected off sale|批量下架/i }).click();
    const [batchDraftRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products/batch-status') &&
          res.request().method() === 'POST',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(batchDraftRes.status()).toBe(200);
    await expect(rowA).toContainText(/draft|草稿/i);
    await expect(rowB).toContainText(/draft|草稿/i);

    await rowA.locator('input[type="checkbox"]').check();
    await rowB.locator('input[type="checkbox"]').check();
    await page.getByRole('button', { name: /Publish selected|批量上架/i }).click();
    const [batchPubRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products/batch-status') &&
          res.request().method() === 'POST',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(batchPubRes.status()).toBe(200);
    await expect(rowA).toContainText(/published|已发布/i);

    // 3. 勾选两个商品：批量改价预览 -> 应用调价（二次确认） -> 回滚调价（二次确认）
    await rowA.locator('input[type="checkbox"]').check();
    await rowB.locator('input[type="checkbox"]').check();
    const previewPriceBtn = page.getByRole('button', { name: /Preview price change|预览调价/i });
    if (!(await previewPriceBtn.isVisible().catch(() => false))) {
      await page
        .locator('summary', { hasText: /Price adjustment and album sync|批量调价与相册同步/i })
        .first()
        .click();
    }
    await page.getByLabel(/Adjustment value|调整数值/i).fill('10');
    const [previewRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/price-changes/preview') &&
          res.request().method() === 'POST',
      ),
      previewPriceBtn.click(),
    ]);
    expect([200, 201]).toContain(previewRes.status());

    await page.getByRole('button', { name: /Apply prices|应用调价/i }).click();
    const [applyRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/price-changes/') &&
          res.url().endsWith('/apply') &&
          res.request().method() === 'POST',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(applyRes.status()).toBe(200);

    await page.getByRole('button', { name: /Rollback prices|回滚调价/i }).click();
    const [rollbackRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/price-changes/') &&
          res.url().endsWith('/rollback') &&
          res.request().method() === 'POST',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(rollbackRes.status()).toBe(200);

    tracker.assertClean();
  });

  test('08 - 回收站彻底清理(purge)、评论删除恢复、询价删除与用户端注销身份闭环', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tracker = attachErrorTracker(page);
    const cleanTag = Date.now().toString(36);
    const purgeAlbumTitle = `PurgeAlbum-${cleanTag}`;
    const commentText = `E2E-Comment-${cleanTag}`;
    const leadName = `E2E-Lead-${cleanTag}`;

    // 1. 用户端：先建立访客身份，提交评论与询价，并在 /settings 验证注销身份（关键字二次确认）
    await page.goto('/', { waitUntil: 'networkidle' });
    await completeOnboardingDrawerIfVisible(page, `CleanUser-${cleanTag}`);
    await dismissCookieBannerIfVisible(page);

    await page.evaluate(
      async ({ cText, lName }) => {
        const albumsRes = await fetch('/api/v1/public/albums');
        const albumsBody = (await albumsRes.json()) as {
          data?: Array<{ id: string }>;
        };
        const albumId = albumsBody.data?.[0]?.id;
        if (albumId) {
          await fetch('/api/v1/public/comments', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              targetType: 'album',
              targetId: albumId,
              body: cText,
              consent: true,
            }),
          });
        }
        const leadRes = await fetch('/api/v1/public/leads', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            targetType: 'album',
            targetId: albumId,
            name: lName,
            contact: `lead-${lName}@example.com`,
            message: 'E2E inquiry for deletion test',
            consent: true,
          }),
        });
        if (!leadRes.ok) throw new Error(`Create lead failed: ${leadRes.status}`);
      },
      { cText: commentText, lName: leadName },
    );

    await page.goto('/settings', { waitUntil: 'networkidle' });
    await dismissCookieBannerIfVisible(page);
    const pwaBannerInDeleteTest = page.getByTestId('pwa-install-banner');
    if (await pwaBannerInDeleteTest.isVisible().catch(() => false)) {
      await pwaBannerInDeleteTest.locator('button').last().click();
      await expect(pwaBannerInDeleteTest).toBeHidden();
    }
    const deleteIdBtn = page.getByTestId('settings-delete-identity');
    await expect(deleteIdBtn).toBeVisible();
    await deleteIdBtn.click();
    const confirmInput = page.getByTestId('confirm-dialog-input');
    await expect(confirmInput).toBeVisible();
    const btnText = (await deleteIdBtn.innerText()).trim();
    const keyword = /注销/.test(btnText) ? '确认删除' : 'DELETE';
    await confirmInput.fill(keyword);
    const [deleteMeRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/social/me') &&
          res.request().method() === 'DELETE',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(deleteMeRes.status()).toBe(200);
    await page.waitForURL(/\/$/, { timeout: 10_000 });

    // 2. 商家端登录：评论删除（二次确认）+ 恢复；询价删除（二次确认）；回收站彻底清理 purge（二次确认）
    await page.goto(`/${ADMIN_ENTRY_CODE}/login`, { waitUntil: 'networkidle' });
    await page.locator('input[autocomplete="username"]').fill(ADMIN_EMAIL);
    await page.locator('input[autocomplete="current-password"]').fill(ADMIN_PASSWORD);
    const [loginRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/auth/login') &&
          res.request().method() === 'POST',
      ),
      page.locator('form button[type="submit"]').click(),
    ]);
    expect(loginRes.status()).toBe(200);

    // 2a. 评论删除与恢复
    await page.goto(`/${ADMIN_ENTRY_CODE}/comments?status=all`, { waitUntil: 'networkidle' });
    const commentRow = page.locator('main ul > li', { hasText: commentText }).first();
    if (await commentRow.isVisible().catch(() => false)) {
      await commentRow.getByRole('button', { name: /Delete|删除/i }).click();
      const [delCommentRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/admin/comments/') &&
            res.request().method() === 'DELETE',
        ),
        page.getByTestId('confirm-dialog-confirm').click(),
      ]);
      expect(delCommentRes.status()).toBe(200);

      const commentFilterCard = page.locator('details[data-slot="filter-card"]').first();
      if (await commentFilterCard.count()) {
        await commentFilterCard.locator('summary').click();
      }
      await page.locator('main select').first().selectOption('deleted');
      const deletedCommentRow = page.locator('main ul > li', { hasText: commentText }).first();
      await expect(deletedCommentRow).toBeVisible();
      const [restoreCommentRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/admin/comments/') &&
            res.url().endsWith('/restore') &&
            res.request().method() === 'POST',
        ),
        deletedCommentRow.getByRole('button', { name: /Restore|恢复/i }).click(),
      ]);
      expect(restoreCommentRes.status()).toBe(200);
    }

    // 2b. 询价删除进回收站 -> 回收站恢复到原相册 -> 关联相册删除后询价恢复按钮置灰且显示“不可恢复”
    await page.goto(`/${ADMIN_ENTRY_CODE}/leads`, { waitUntil: 'networkidle' });
    const leadRow = page.locator('main ul > li', { hasText: leadName }).first();
    await expect(leadRow).toBeVisible();
    await leadRow.getByRole('button', { name: /Delete|删除/i }).click();
    const [delLeadRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/leads/') &&
          res.request().method() === 'DELETE',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect(delLeadRes.status()).toBe(200);
    await expect(page.locator('main ul > li', { hasText: leadName })).toHaveCount(0);

    // 回收站恢复询价（关联相册仍存在，可恢复）
    await page.goto(`/${ADMIN_ENTRY_CODE}/recycle-bin`, { waitUntil: 'networkidle' });
    await page.locator('[role="search"] input[type="search"]').first().fill(leadName);
    const binLeadRow = page.locator('main ul > li', { hasText: leadName }).first();
    await expect(binLeadRow).toBeVisible();
    const restoreLeadBtn = binLeadRow.getByRole('button', { name: /Restore|恢复/i });
    await expect(restoreLeadBtn).toBeEnabled();
    const [restoreLeadRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/storage/recycle-bin/') &&
          res.url().endsWith('/restore') &&
          res.request().method() === 'POST',
      ),
      restoreLeadBtn.click(),
    ]);
    expect(restoreLeadRes.status()).toBe(200);

    // 2c. 新建临时相册及关联询价，先删除询价进回收站，再删除该相册进回收站，验证询价恢复按钮置灰并提示“不可恢复”
    const unrecTag = Date.now().toString(36);
    const unrecAlbumTitle = `UnrecAlbum-${unrecTag}`;
    const unrecLeadName = `UnrecLead-${unrecTag}`;
    await page.evaluate(
      async ({ aTitle, lName, tag }) => {
        const albumRes = await fetch('/api/v1/admin/albums', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: aTitle,
            description: '',
            visibility: 'public',
            allowComments: false,
            allowDownload: false,
          }),
        });
        if (!albumRes.ok) throw new Error(`Create unrec album failed: ${albumRes.status}`);
        const albumBody = (await albumRes.json()) as { data: { id: string } };
        const albumId = albumBody.data.id;
        await fetch(`/api/v1/admin/albums/${albumId}/publish`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ notifyMode: 'silent' }),
        });
        const leadRes = await fetch('/api/v1/public/leads', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            targetType: 'album',
            targetId: albumId,
            name: lName,
            contact: `unrec-${tag}@example.com`,
            message: 'Unrecoverable lead check',
            consent: true,
          }),
        });
        if (!leadRes.ok) throw new Error(`Create unrec lead failed: ${leadRes.status}`);
        const leadBody = (await leadRes.json()) as { data: { id: string } };
        await fetch(`/api/v1/admin/leads/${leadBody.data.id}`, { method: 'DELETE' });
        await fetch(`/api/v1/admin/albums/${albumId}`, { method: 'DELETE' });
      },
      { aTitle: unrecAlbumTitle, lName: unrecLeadName, tag: unrecTag },
    );

    await page.goto(`/${ADMIN_ENTRY_CODE}/recycle-bin`, { waitUntil: 'networkidle' });
    await page.locator('[role="search"] input[type="search"]').first().fill(unrecLeadName);
    const unrecLeadRow = page.locator('main ul > li', { hasText: unrecLeadName }).first();
    await expect(unrecLeadRow).toBeVisible();
    await expect(unrecLeadRow.getByRole('button', { name: /Restore|恢复/i })).toBeDisabled();
    await expect(unrecLeadRow).toContainText(/不可恢复|Unrecoverable/i);

    // 2c. 回收站彻底清理 purge（二次确认）
    await page.evaluate(async (title) => {
      const createRes = await fetch('/api/v1/admin/albums', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title,
          description: '',
          visibility: 'public',
          allowComments: false,
          allowDownload: false,
        }),
      });
      if (!createRes.ok) throw new Error(`Create purge album failed: ${createRes.status}`);
      const created = (await createRes.json()) as { data: { id: string } };
      const delRes = await fetch(`/api/v1/admin/albums/${created.data.id}`, {
        method: 'DELETE',
      });
      if (!delRes.ok) throw new Error(`Soft delete purge album failed: ${delRes.status}`);
    }, purgeAlbumTitle);

    await page.goto(`/${ADMIN_ENTRY_CODE}/recycle-bin`, { waitUntil: 'networkidle' });
    await page.locator('[role="search"] input[type="search"]').first().fill(purgeAlbumTitle);
    const binRow = page.locator('main ul > li', { hasText: purgeAlbumTitle }).first();
    await expect(binRow).toBeVisible();
    await binRow.getByRole('button', { name: /Purge|彻底清理/i }).click();
    const [purgeRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/storage/recycle-bin/') &&
          res.url().endsWith('/purge') &&
          res.request().method() === 'POST',
      ),
      page.getByTestId('confirm-dialog-confirm').click(),
    ]);
    expect([200, 409, 412]).toContain(purgeRes.status());
    if (purgeRes.status() === 200) {
      await expect(page.locator('main ul > li', { hasText: purgeAlbumTitle })).toHaveCount(0);
    }

    tracker.assertClean();
  });

  test('10 - 移除商品与相册翻译及动态机翻、私密聊天预览零泄露与原文保真', async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    const tracker = attachErrorTracker(page);
    const tag = Date.now().toString(36);
    const zhPublicAlbumTitle = `春季真丝新品相册-${tag}`;
    const zhPrivateAlbumTitle = `私密老客专属选款-${tag}`;
    const zhProductName = `桑蚕丝宽松衬衫-${tag}`;
    const zhVisitorComment = `买家原话实拍咨询-${tag}`;

    await page.goto(`/${ADMIN_ENTRY_CODE}/login`, { waitUntil: 'networkidle' });
    await page.locator('input[autocomplete="username"]').fill(ADMIN_EMAIL);
    await page.locator('input[autocomplete="current-password"]').fill(ADMIN_PASSWORD);
    const [loginRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/auth/login') &&
          res.request().method() === 'POST',
      ),
      page.locator('form button[type="submit"]').click(),
    ]);
    expect(loginRes.status()).toBe(200);
    await page.waitForLoadState('networkidle');

    // 创建已发布公开商品、公开相册与已发布私密相册（全中文内容）
    const created = await page.evaluate(
      async ({ pubAlbum, privAlbum, prodName, commentText }) => {
        const postJson = async (url: string, payload: unknown) => {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (!res.ok) throw new Error(`${url} failed: ${res.status}`);
          return (await res.json()) as { data: { id: string; slug?: string } };
        };
        const productRes = await postJson('/api/v1/admin/products', {
          name: prodName,
          summary: '夏季轻薄透气款',
          description: '高品质桑蚕丝面料制作',
          currency: 'CNY',
          availability: 'available',
          variants: [
            {
              name: '经典象牙白',
              sku: `SKU-W2-${Date.now().toString(36)}`,
              currency: 'CNY',
              availability: 'available',
              mixBatchRule: '混批三件起订',
            },
          ],
        });
        await postJson(`/api/v1/admin/products/${productRes.data.id}/publish`, {
          notifyMode: 'silent',
        });

        const pubRes = await postJson('/api/v1/admin/albums', {
          title: pubAlbum,
          description: '春季精选真丝系列展示',
          visibility: 'public',
          allowComments: true,
        });
        await postJson(`/api/v1/admin/albums/${pubRes.data.id}/publish`, {
          notifyMode: 'silent',
        });

        const privRes = await postJson('/api/v1/admin/albums', {
          title: privAlbum,
          description: '仅向私密访客展示',
          visibility: 'private',
          allowComments: false,
        });
        await postJson(`/api/v1/admin/albums/${privRes.data.id}/publish`, {
          notifyMode: 'silent',
        });

        // 给公开相册提交一条访客中文评论并由管理员审核通过
        const cRes = await postJson('/api/v1/public/comments', {
          targetType: 'album',
          targetId: pubRes.data.id,
          displayName: 'E2E 访客',
          body: commentText,
        });
        await postJson(`/api/v1/admin/comments/${cRes.data.id}/approve`, {});

        // 创建私密相册分享链接
        const shareRes = await postJson(`/api/v1/admin/albums/${privRes.data.id}/share-links`, {
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        });
        return {
          productId: productRes.data.id,
          productSlug: productRes.data.slug ?? '',
          publicAlbumId: pubRes.data.id,
          publicAlbumSlug: pubRes.data.slug ?? '',
          privateAlbumId: privRes.data.id,
          privateAlbumSlug: privRes.data.slug ?? '',
          privateShareUrl: (shareRes.data as unknown as { url: string }).url,
        };
      },
      {
        pubAlbum: zhPublicAlbumTitle,
        privAlbum: zhPrivateAlbumTitle,
        prodName: zhProductName,
        commentText: zhVisitorComment,
      },
    );

    // 私域聊天 UA 请求私密相册不得泄露任何元数据
    const secretOgRes = await page.request.get(
      `/albums/${encodeURIComponent(created.privateAlbumSlug)}`,
      { headers: { 'user-agent': 'WhatsApp/2.23' } },
    );
    expect(secretOgRes.status()).toBe(404);
    expect(await secretOgRes.text()).not.toContain(zhPrivateAlbumTitle);

    // 验证内容翻译接口均已下线返回 404
    const adminTransRes = await page.request.get(
      `/api/v1/admin/translations?resourceType=album&resourceId=${created.publicAlbumId}`,
    );
    expect(adminTransRes.status()).toBe(404);
    const publicTransRes = await page.request.get(
      `/api/v1/public/content-translations?resourceType=album&resourceId=${created.publicAlbumId}&locale=en-US`,
    );
    expect(publicTransRes.status()).toBe(404);

    // 验证商家端商品编辑页与相册编辑页不再渲染「商品与相册翻译」卡片
    await page.goto(`/${ADMIN_ENTRY_CODE}/products/${created.productId}?lang=zh-CN`, {
      waitUntil: 'networkidle',
    });
    await expect(page.getByText(/商品与相册翻译|Product and album translations/i)).toHaveCount(0);

    await page.goto(`/${ADMIN_ENTRY_CODE}/albums/${created.publicAlbumId}?lang=zh-CN`, {
      waitUntil: 'networkidle',
    });
    await expect(page.getByText(/商品与相册翻译|Product and album translations/i)).toHaveCount(0);

    // 访客端切换到英文：静态 UI 为英文，而相册标题与访客评论均原样保留中文（0 机翻）
    const visitorContext = await browser.newContext();
    const visitorPage = await visitorContext.newPage();
    const [initialStateRes] = await Promise.all([
      visitorPage.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/public/interaction-state/album/${created.publicAlbumId}`) &&
          res.request().method() === 'GET',
      ),
      visitorPage.goto(`/albums/${created.publicAlbumSlug}?lang=en-US`, {
        waitUntil: 'networkidle',
      }),
    ]);
    expect(initialStateRes.status()).toBe(200);
    const initialStateBody = (await initialStateRes.json()) as {
      data?: { counts?: Record<string, unknown> };
    };
    expect(initialStateBody.data?.counts).toBeDefined();
    expect('dislike' in (initialStateBody.data?.counts ?? {})).toBe(false);
    await completeOnboardingDrawerIfVisible(visitorPage);
    await dismissCookieBannerIfVisible(visitorPage);
    const pwaBanner = visitorPage.getByTestId('pwa-install-banner');
    if (await pwaBanner.isVisible().catch(() => false)) {
      await pwaBanner.locator('button').last().click();
      await expect(pwaBanner).toBeHidden();
    }
    await expect(visitorPage.locator('h1')).toHaveText(zhPublicAlbumTitle);
    await expect(visitorPage.locator('main')).toContainText(zhVisitorComment);

    // 验证前台展示 like/interested/favorite 计数并严格隐藏 dislike 计数
    const likeBtn = visitorPage.getByRole('button', { name: /^(Like|喜欢)/i }).first();
    const dislikeBtn = visitorPage.getByRole('button', { name: /^(Dislike|不喜欢)/i }).first();
    const interestedBtn = visitorPage.getByRole('button', { name: /^(Interested|感兴趣|已感兴趣)/i }).first();
    const favoriteBtn = visitorPage.getByRole('button', { name: /^(Favorite|Favorited|收藏|已收藏)/i }).first();
    await likeBtn.scrollIntoViewIfNeeded();
    const [likeRes] = await Promise.all([
      visitorPage.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/public/reactions/album/${created.publicAlbumId}`) &&
          res.request().method() === 'PUT',
      ),
      likeBtn.click(),
    ]);
    expect(likeRes.status()).toBe(200);
    const likeBody = (await likeRes.json()) as {
      data?: { value?: string; counts?: Record<string, unknown> };
    };
    expect(likeBody.data?.value).toBe('like');
    expect('dislike' in (likeBody.data?.counts ?? {})).toBe(false);
    await expect(visitorPage.getByTestId('reaction-like-count')).toBeVisible();

    const [dislikeRes] = await Promise.all([
      visitorPage.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/public/reactions/album/${created.publicAlbumId}`) &&
          res.request().method() === 'PUT',
      ),
      dislikeBtn.click(),
    ]);
    expect(dislikeRes.status()).toBe(200);
    const dislikeBody = (await dislikeRes.json()) as {
      data?: { value?: string; counts?: Record<string, unknown> };
    };
    expect(dislikeBody.data?.value).toBe('dislike');
    expect('dislike' in (dislikeBody.data?.counts ?? {})).toBe(false);
    await expect(dislikeBtn).not.toContainText(/\d/);

    await interestedBtn.scrollIntoViewIfNeeded();
    const [interestRes] = await Promise.all([
      visitorPage.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/public/interests/album/${created.publicAlbumId}`) &&
          res.request().method() === 'PUT',
      ),
      interestedBtn.click(),
    ]);
    expect(interestRes.status()).toBe(200);
    const interestBody = (await interestRes.json()) as {
      data?: { counts?: Record<string, unknown> };
    };
    expect('dislike' in (interestBody.data?.counts ?? {})).toBe(false);
    await expect(visitorPage.getByTestId('reaction-interested-count')).toBeVisible();

    const [favoriteRes] = await Promise.all([
      visitorPage.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/public/favorites/album/${created.publicAlbumId}`) &&
          res.request().method() === 'PUT',
      ),
      favoriteBtn.click(),
    ]);
    expect(favoriteRes.status()).toBe(200);
    const favoriteBody = (await favoriteRes.json()) as {
      data?: { counts?: Record<string, unknown> };
    };
    expect('dislike' in (favoriteBody.data?.counts ?? {})).toBe(false);
    await expect(visitorPage.getByTestId('reaction-favorite-count')).toBeVisible();

    const shareParsed = new URL(created.privateShareUrl);
    await visitorPage.goto(`${shareParsed.pathname}${shareParsed.search}`, {
      waitUntil: 'networkidle',
    });
    await visitorPage.getByRole('button', { name: /Open album|打开相册/i }).click();
    await visitorPage.waitForURL(/\/albums\/.+\?entry=share/, { timeout: 10_000 });
    await visitorPage.goto(
      `${new URL(visitorPage.url()).pathname}?entry=share&lang=en-US`,
      { waitUntil: 'networkidle' },
    );
    await expect(visitorPage.locator('h1')).toHaveText(zhPrivateAlbumTitle);
    await expect(visitorPage.getByTestId('share-enter-store-fab')).toHaveAccessibleName(
      /Enter store/i,
    );
    await visitorContext.close();

    // 商家端「动态互动 Tab」、相册列表微标与经营分析排行完整查阅四项互动（含 dislike）
    await page.goto(`/${ADMIN_ENTRY_CODE}/feed?tab=reactions`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('admin-feed-reactions-summary')).toBeVisible();
    await expect(page.getByTestId('admin-feed-reactions-list')).toBeVisible();
    await page.getByTestId('admin-feed-reaction-type-filter').selectOption('dislike');
    await expect(page.getByTestId('admin-feed-reactions-list')).toContainText(zhPublicAlbumTitle);
    const feedReactionsOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(feedReactionsOverflow).toBeLessThanOrEqual(2);

    await page.goto(`/${ADMIN_ENTRY_CODE}/albums`, { waitUntil: 'networkidle' });
    const adminAlbumRow = page.locator('main ul li').filter({ hasText: zhPublicAlbumTitle }).first();
    await expect(adminAlbumRow).toBeVisible();
    await expect(adminAlbumRow.getByTestId('admin-reaction-badges')).toBeVisible();
    await expect(adminAlbumRow.locator('[data-reaction-kind="dislike"]')).toBeVisible();

    await page.goto(`/${ADMIN_ENTRY_CODE}/analytics`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('analytics-reaction-summary')).toBeVisible();
    await expect(page.getByTestId('analytics-top-reactions')).toBeVisible();
    await expect(page.getByTestId('analytics-top-reactions')).toContainText(zhPublicAlbumTitle);

    // Nginx 安全头与防爬边界、敏感路径拦截以及管理员观测指标鉴权验证
    const homeSecRes = await page.request.get('/');
    expect(homeSecRes.status()).toBe(200);
    expect(homeSecRes.headers()['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(homeSecRes.headers()['permissions-policy']).toContain('camera=()');
    expect(homeSecRes.headers()['content-security-policy']).toContain("default-src 'self'");
    expect((await page.request.get('/assets/app.js.map')).status()).toBe(404);
    expect((await page.request.get('/.env')).status()).toBe(404);
    expect((await page.request.get('/wp-login.php')).status()).toBe(403);
    expect(
      (
        await page.request.get('/', {
          headers: { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await page.request.get('/robots.txt', {
          headers: { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' },
        })
      ).status(),
    ).toBe(200);
    const adminMetricsRes = await page.request.get('/api/v1/admin/metrics');
    expect(adminMetricsRes.status()).toBe(200);
    const adminMetricsBody = (await adminMetricsRes.json()) as {
      data?: {
        runtime?: { httpResponses?: { total?: number } };
        business?: { ordersTotal?: number };
      };
    };
    expect(adminMetricsBody.data?.runtime?.httpResponses?.total).toBeGreaterThan(0);
    expect(typeof adminMetricsBody.data?.business?.ordersTotal).toBe('number');

    const anonCtx = await page.context().browser()!.newContext();
    const unauthMetricsRes = await anonCtx.request.get(
      `${new URL(page.url()).origin}/api/v1/admin/metrics`,
    );
    expect(unauthMetricsRes.status()).toBe(401);
    await anonCtx.close();

    tracker.assertClean();
  });
});

test.describe('PWA Manifest 与离线缓存 Shell 验证 (Headless Playwright)', () => {
  test.use({ serviceWorkers: 'allow' });

  test('09 - PWA Manifest、Service Worker 缓存边界与离线 Shell 验证', async ({
    page,
    context,
  }, testInfo) => {
    await page.goto('/');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
      'href',
      '/manifest.webmanifest',
    );

    const manifest = await page.evaluate(async () => {
      const response = await fetch('/manifest.webmanifest');
      return (await response.json()) as {
        display: string;
        start_url: string;
        icons: Array<{ src: string }>;
      };
    });
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.icons.some((icon) => icon.src === '/icons/icon.svg')).toBe(true);

    await page.waitForFunction(async () => {
      if (!('serviceWorker' in navigator)) return false;
      await navigator.serviceWorker.ready;
      return true;
    });
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

    const cacheBoundary = await page.evaluate(async () => {
      const apiResponse = await fetch('/api/v1/public/settings');
      const mediaResponse = await fetch('/media/not-cached.webp');
      const uploadResponse = await fetch('/api/v1/admin/media', {
        method: 'POST',
        body: 'not-an-upload',
      });
      const cacheKeys: string[] = [];
      for (const cacheName of await caches.keys()) {
        const cache = await caches.open(cacheName);
        for (const request of await cache.keys()) {
          cacheKeys.push(new URL(request.url).pathname);
        }
      }
      return {
        apiStatus: apiResponse.status,
        mediaStatus: mediaResponse.status,
        uploadStatus: uploadResponse.status,
        cacheKeys,
      };
    });
    expect(cacheBoundary.apiStatus).toBe(200);
    expect(cacheBoundary.mediaStatus).toBe(404);
    expect(cacheBoundary.uploadStatus).toBe(401);
    expect(cacheBoundary.cacheKeys.some((key) => key.startsWith('/api/'))).toBe(false);
    expect(cacheBoundary.cacheKeys.some((key) => key.startsWith('/media/'))).toBe(false);

    const cachedShell = await page.evaluate(async () => {
      const response = await caches.match('/index.html');
      return response?.ok === true;
    });
    expect(cachedShell).toBe(true);
    if (testInfo.project.name === 'webkit-mobile') return;

    await context.setOffline(true);
    try {
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();
    } finally {
      await context.setOffline(false);
    }

    await expect(page.getByTestId('pwa-install-btn')).toHaveCount(0);
    await context.setOffline(true);
    await expect(
      page.getByText(/Offline mode: cached pages remain available\.|离线模式|当前处于离线状态/i),
    ).toBeVisible();
    await context.setOffline(false);
    await expect(
      page.getByText(/Offline mode: cached pages remain available\.|离线模式|当前处于离线状态/i),
    ).toBeHidden();

    await page.evaluate(() => {
      const event = new Event('beforeinstallprompt', { cancelable: true });
      Object.defineProperties(event, {
        prompt: {
          value: async () => {
            window.localStorage.setItem('__pwaPromptCalled', 'true');
          },
        },
        userChoice: {
          value: Promise.resolve({ outcome: 'accepted' }),
        },
      });
      window.dispatchEvent(event);
    });
    const installButton = page.getByTestId('pwa-install-btn');
    await expect(installButton).toBeVisible();
    await installButton.click();
    await expect(installButton).toHaveCount(0);
    expect(await page.evaluate(() => window.localStorage.getItem('__pwaPromptCalled'))).toBe('true');
  });
});
