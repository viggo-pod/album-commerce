import { expect, test, type Page } from '@playwright/test';

import {
  e2eAdminEmail,
  e2eAdminPassword,
  expectNoHorizontalOverflow,
  uploadFiles,
} from './fixtures.js';

const ADMIN_ENTRY = process.env.VITE_ADMIN_ENTRY_CODE ?? 'admin';

// 全站交互入口与所有业务表单端到端闭环回归套件
test.describe.serial('all interactive forms and entry points', () => {
  test.use({ serviceWorkers: 'block' });

  let uniqueTag = '';
  let uploadedMediaName = '';
  let productName = '';
  let productSlug = '';
  let publicAlbumTitle = '';
  let publicAlbumSlug = '';
  let privateAlbumTitle = '';
  let privateShareUrl = '';
  const privateSharePassword = 'share-pass-2026-ok';
  let couponCode = '';
  let pricingGroupName = '';
  let commentDisplayName = '';
  let inquiryContact = '';
  let orderNumber = '';

  function attachErrorListeners(page: Page) {
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 500) {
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
    const cookieBanner = page.locator('aside[aria-label="Cookie Consent"]');
    if (await cookieBanner.isVisible().catch(() => false)) {
      const btn = cookieBanner
        .getByRole('button', {
          name: /Essential cookies only|Reject Non-Essential|Accept all|仅使用必要|全部接受/i,
        })
        .first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await expect(cookieBanner).toBeHidden({ timeout: 5000 }).catch(() => undefined);
      }
    }
  }

  async function dismissPwaBannerIfVisible(page: Page) {
    const pwaBanner = page.getByTestId('pwa-install-banner');
    if (await pwaBanner.isVisible().catch(() => false)) {
      await pwaBanner.locator('button').last().click();
      await expect(pwaBanner).toBeHidden({ timeout: 5000 }).catch(() => undefined);
    }
  }

  async function loginAsAdmin(page: Page) {
    await page.goto(`/${ADMIN_ENTRY}/login`, { waitUntil: 'networkidle' });
    await dismissCookieBannerIfVisible(page);
    await page.getByLabel(/Email|Account email|邮箱|账号/i).fill(e2eAdminEmail);
    await page.locator('input[type="password"]').fill(e2eAdminPassword);
    await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/auth/login') &&
          res.request().method() === 'POST',
      ),
      page.locator('form button[type="submit"]').first().click(),
    ]);
    await expect(page).toHaveURL(new RegExp(`/${ADMIN_ENTRY}(?:/m)?$`));
    await expect(page.getByRole('heading', { name: /Quick actions|商家快捷入口/i })).toBeVisible({
      timeout: 15_000,
    });
  }

  test.beforeAll(async () => {
    uniqueTag = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    uploadedMediaName = `forms-media-${uniqueTag}.png`;
    productName = `Forms Tote ${uniqueTag}`;
    publicAlbumTitle = `Forms Public Album ${uniqueTag}`;
    privateAlbumTitle = `Forms Private Album ${uniqueTag}`;
    couponCode = `COUPON${uniqueTag.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10).toUpperCase()}`;
    pricingGroupName = `VIP Group ${uniqueTag}`;
    commentDisplayName = `Buyer ${uniqueTag}`;
    inquiryContact = `lead-${uniqueTag}@example.com`;
  });

  test('01 - seller login and recovery entry forms', async ({ page }) => {
    const tracker = attachErrorListeners(page);
    await page.goto(`/${ADMIN_ENTRY}/login`, { waitUntil: 'networkidle' });
    await dismissCookieBannerIfVisible(page);
    await expectNoHorizontalOverflow(page);

    // 验证忘记密码切换表单与返回登录表单
    const forgotBtn = page.getByRole('button', { name: /Forgot password|忘记密码/i });
    await forgotBtn.click();
    await expect(page.getByRole('button', { name: /Send recovery|发送恢复/i })).toBeVisible();
    await page.getByRole('button', { name: /Back to sign in|返回登录/i }).click();

    await loginAsAdmin(page);
    await expectNoHorizontalOverflow(page);
    tracker.assertClean();
  });

  test('02 - seller me dashboard, store settings all controls/buttons, password reset & account profile', async ({
    page,
    browserName,
  }) => {
    test.setTimeout(120_000);
    const tracker = attachErrorListeners(page);
    if (browserName === 'chromium') {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);
    }
    await loginAsAdmin(page);

    // 商家「我的」指标显隐按钮切换
    const metricToggle = page.locator('[data-slot="metric-toggle"]').first();
    await expect(metricToggle).toBeVisible();
    await metricToggle.click();
    await expect(metricToggle).toHaveAttribute('aria-pressed', 'true');
    await metricToggle.click();
    await expect(metricToggle).toHaveAttribute('aria-pressed', 'false');

    // 从商家「我的」快捷入口进入店铺设置
    await page.getByRole('link', { name: /Store settings|店铺设置/i }).first().click();
    await expect(page).toHaveURL(/\/admin\/settings/);
    await expectNoHorizontalOverflow(page);

    const originalRes = await page.request.get('/api/v1/admin/settings');
    expect(originalRes.status()).toBe(200);
    const originalSettings = ((await originalRes.json()) as { data?: Record<string, unknown>; storeName?: string });
    const baseline = (originalSettings.data ?? originalSettings) as {
      storeName?: string;
      defaultCurrency?: string;
      contactEmail?: string | null;
      logoUrl?: string | null;
      contactPhone?: string | null;
      contactWhatsapp?: string | null;
      contactCustomUrl?: string | null;
      locale?: string;
      timeZone?: string;
      commentAutoPublish?: boolean;
      featureFlags?: {
        comments?: boolean;
        analytics?: boolean;
        reactions?: boolean;
        downloads?: boolean;
      };
    };

    const settingsForm = page.locator('form').first();
    await settingsForm.getByLabel(/Store name|店铺名称/i).fill(`Updated Store ${uniqueTag}`);
    await settingsForm.getByLabel(/Default currency|默认货币|默认币种/i).selectOption('USD');
    await settingsForm.getByLabel(/Contact email|联系邮箱/i).fill('ops-check@example.com');
    await settingsForm.getByLabel(/Logo URL|Logo 地址/i).fill('https://example.com/logo.png');
    await settingsForm.getByLabel(/Contact phone|联系电话/i).fill('+61-400-111-222');
    await settingsForm.getByLabel(/WhatsApp/i).fill('61400111222');
    await settingsForm.getByLabel(/Custom contact URL|自定义联系/i).fill('https://example.com/contact');
    await settingsForm.getByLabel(/Default language|默认语言/i).selectOption('zh-CN');
    await settingsForm.getByLabel(/Store time zone|店铺时区/i).selectOption('Asia/Shanghai');

    const autoPublishCheckbox = settingsForm.getByLabel(/Auto-publish comments|自动发布评论/i);
    await autoPublishCheckbox.setChecked(!(baseline.commentAutoPublish ?? false));

    const commentsCheckbox = settingsForm.getByLabel(/Enable comments|启用评论/i);
    const analyticsCheckbox = settingsForm.getByLabel(/Enable analytics|启用分析|启用统计/i);
    const reactionsCheckbox = settingsForm.getByLabel(/Enable reactions|启用互动/i);
    const downloadsCheckbox = settingsForm.getByLabel(/Enable downloads|启用下载/i);

    await commentsCheckbox.setChecked(false);
    await analyticsCheckbox.setChecked(false);
    await reactionsCheckbox.setChecked(false);
    await downloadsCheckbox.setChecked(false);

    const [saveRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/settings') &&
          res.request().method() === 'PUT',
      ),
      settingsForm.locator('button[type="submit"]').click(),
    ]);
    expect(saveRes.status()).toBe(200);

    await page.reload({ waitUntil: 'networkidle' });
    const reloadedForm = page.locator('form').first();
    await expect(reloadedForm.getByLabel(/Store name|店铺名称/i)).toHaveValue(`Updated Store ${uniqueTag}`);
    await expect(reloadedForm.getByLabel(/Default currency|默认货币|默认币种/i)).toHaveValue('USD');
    await expect(reloadedForm.getByLabel(/Enable comments|启用评论/i)).not.toBeChecked();

    // 还原店铺配置（如果前置因异常中断过，确保不保留临时测试名称）
    const cleanStoreName =
      baseline.storeName && !baseline.storeName.startsWith('Updated Store ')
        ? baseline.storeName
        : 'North Coast Studio';
    const cleanLocale = baseline.locale === 'zh-CN' || baseline.locale === 'en-US' ? baseline.locale : 'en-US';
    await reloadedForm.getByLabel(/Store name|店铺名称/i).fill(cleanStoreName);
    await reloadedForm.getByLabel(/Default currency|默认货币|默认币种/i).selectOption('AUD');
    await reloadedForm.getByLabel(/Contact email|联系邮箱/i).fill(baseline.contactEmail?.includes('ops-check') ? '' : (baseline.contactEmail || ''));
    await reloadedForm.getByLabel(/Logo URL|Logo 地址/i).fill(baseline.logoUrl === 'https://example.com/logo.png' ? '' : (baseline.logoUrl || ''));
    await reloadedForm.getByLabel(/Contact phone|联系电话/i).fill(baseline.contactPhone === '+61-400-111-222' ? '' : (baseline.contactPhone || ''));
    await reloadedForm.getByLabel(/WhatsApp/i).fill(baseline.contactWhatsapp === '61400111222' ? '' : (baseline.contactWhatsapp || ''));
    await reloadedForm.getByLabel(/Custom contact URL|自定义联系/i).fill(baseline.contactCustomUrl === 'https://example.com/contact' ? '' : (baseline.contactCustomUrl || ''));
    await reloadedForm.getByLabel(/Default language|默认语言/i).selectOption(cleanLocale);
    await reloadedForm.getByLabel(/Store time zone|店铺时区/i).selectOption('UTC');
    await reloadedForm.getByLabel(/Auto-publish comments|自动发布评论/i).setChecked(false);
    await reloadedForm.getByLabel(/Enable comments|启用评论/i).setChecked(true);
    await reloadedForm.getByLabel(/Enable analytics|启用分析|启用统计/i).setChecked(true);
    await reloadedForm.getByLabel(/Enable reactions|启用互动/i).setChecked(true);
    await reloadedForm.getByLabel(/Enable downloads|启用下载/i).setChecked(true);

    const [restoreRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/settings') &&
          res.request().method() === 'PUT',
      ),
      reloadedForm.locator('button[type="submit"]').click(),
    ]);
    expect(restoreRes.status()).toBe(200);

    // 验证修改密码表单并立刻改回默认密码
    const tempPassword = `TempPass-${uniqueTag}-9999`;
    const passwordForm = page.locator('form').nth(1);
    await passwordForm.getByLabel(/Current password|当前密码/i).fill(e2eAdminPassword);
    await passwordForm.getByLabel(/New password|新密码/i).fill(tempPassword);
    const [pwChangeRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/auth/change-password') &&
          res.request().method() === 'POST',
      ),
      passwordForm.locator('button[type="submit"]').click(),
    ]);
    expect(pwChangeRes.status()).toBe(200);

    await passwordForm.getByLabel(/Current password|当前密码/i).fill(tempPassword);
    await passwordForm.getByLabel(/New password|新密码/i).fill(e2eAdminPassword);
    const [pwRestoreRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/auth/change-password') &&
          res.request().method() === 'POST',
      ),
      passwordForm.locator('button[type="submit"]').click(),
    ]);
    expect(pwRestoreRes.status()).toBe(200);

    // 验证店铺二维码卡片：图片渲染、复制链接按钮与二维码 PNG 下载链接
    const qrCard = page.getByLabel(/Store QR Code|店铺二维码/i);
    const qrImg = qrCard.locator('img');
    await expect(qrImg).toBeVisible();
    await expect(qrImg).toHaveAttribute('src', /^data:image\/png/);

    const copyQrBtn = qrCard.getByRole('button', { name: /Copy Store Link|Store link copied|复制店铺分享链接|已复制店铺链接/i });
    await copyQrBtn.click();

    const downloadQrLink = qrCard.getByRole('link', { name: /Download QR PNG|下载 PNG 二维码|下载二维码/i });
    await expect(downloadQrLink).toHaveAttribute('download', 'store-qr.png');
    await expect(downloadQrLink).toHaveAttribute('href', /^data:image\/png/);
    const downloadPromise = page.waitForEvent('download', { timeout: 5_000 }).catch(() => null);
    await downloadQrLink.click();
    const download = await downloadPromise;
    if (download) {
      expect(download.suggestedFilename()).toBe('store-qr.png');
    }

    tracker.assertClean();
  });

  test('03 - bottom publish entry to media library, folder/tag forms and image upload', async ({
    page,
  }, testInfo) => {
    const tracker = attachErrorListeners(page);
    await loginAsAdmin(page);

    // 从底部「+」入口进入素材库/上传素材
    await page.getByTestId('public-tab-publish').click();
    await page.getByRole('button', { name: /Upload Media|上传素材|Batch import|批量导入|Media|素材/i }).click();
    await expect(page).toHaveURL(/\/admin\/media/);
    await expectNoHorizontalOverflow(page);

    // 展开文件夹与标签折叠区并创建目录和标签
    const folderSummary = page.locator('details summary').filter({
      hasText: /folder|目录|文件夹/i,
    });
    await folderSummary.first().click();

    const folderForm = page.locator('form').filter({
      has: page.getByLabel(/New folder|新建文件夹/i),
    });
    await folderForm.locator('input').fill(`Folder-${uniqueTag}`);
    const [folderRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/media/folders') &&
          res.request().method() === 'POST',
      ),
      folderForm.locator('button[type="submit"]').click(),
    ]);
    expect(folderRes.status()).toBe(201);

    const tagForm = page.locator('form').filter({
      has: page.getByLabel(/New tag|新建标签/i),
    });
    await tagForm.locator('input').fill(`Tag-${uniqueTag}`);
    const [tagRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/media/tags') &&
          res.request().method() === 'POST',
      ),
      tagForm.locator('button[type="submit"]').click(),
    ]);
    expect(tagRes.status()).toBe(201);

    // 上传图片素材并确认就绪
    const uploadPromise = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/v1/admin/media' &&
        res.request().method() === 'POST',
    );
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles(
        uploadFiles(testInfo, 1, `-${uniqueTag}`).map((file) => ({
          ...file,
          name: uploadedMediaName,
        })),
      );
    const uploadRes = await uploadPromise;
    expect(uploadRes.status()).toBe(201);

    await expect(page.getByText(uploadedMediaName).first()).toBeVisible({ timeout: 30_000 });
    tracker.assertClean();
  });

  test('04 - product creation, editor variants/media/publish and excel import preview+execute', async ({
    page,
  }) => {
    const tracker = attachErrorListeners(page);
    await loginAsAdmin(page);

    // 从底部「+」入口点击发布商品直达独立商品新增页
    await page.getByTestId('public-tab-publish').click();
    await page.getByRole('button', { name: /Publish product|发商品|发布商品/i }).click();
    await expect(page).toHaveURL(/\/admin\/products\/new/);

    const createForm = page.locator('form').first();
    await expect(createForm).toBeVisible();
    await createForm.getByLabel(/^Name$|^名称$/i).fill(productName);
    await createForm.getByLabel(/Summary|摘要|卖点|简述/i).fill(`Summary ${uniqueTag}`);
    await createForm.getByLabel(/Item number|货号/i).fill(`SKU-${uniqueTag}`);
    await createForm.getByLabel(/^Price$|^价格$/i).fill('128.00');
    await createForm.getByLabel(/Minimum order|起订量/i).fill('1');
    await createForm.getByLabel(/Mix batch|混批/i).fill('Mix any 2');

    const [createRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          new URL(res.url()).pathname === '/api/v1/admin/products' &&
          res.request().method() === 'POST',
      ),
      createForm.locator('button[type="submit"]').click(),
    ]);
    expect(createRes.status()).toBe(201);
    const createdJson = (await createRes.json()) as { data?: { slug?: string } };
    productSlug = createdJson.data?.slug ?? '';
    await page.goto(`/${ADMIN_ENTRY}/products`, { waitUntil: 'networkidle' });

    // 展开筛选下拉中的分类/标签/品牌创建入口并创建一个临时标签
    const filterToggle = page.locator('[data-slot="filter-toggle"]').first();
    if (await filterToggle.isVisible().catch(() => false)) {
      await filterToggle.click();
    }
    const addBrandBtn = page.getByRole('button', { name: /Create brand|新建品牌|创建品牌/i });
    if (await addBrandBtn.isVisible().catch(() => false)) {
      await addBrandBtn.click();
      const brandModal = page.getByRole('dialog');
      await expect(brandModal).toBeVisible();
      await brandModal.locator('input').fill(`Brand-${uniqueTag}`);
      const [brandRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/admin/brands') &&
            res.request().method() === 'POST',
        ),
        brandModal.locator('button[type="submit"]').click(),
      ]);
      expect(brandRes.status()).toBe(201);
    }

    // 展开 Excel 导入折叠区并上传 CSV 预览后执行导入
    const importDetails = page.locator('details').filter({
      hasText: /Import catalog from Excel|Excel 表格批量导入/i,
    });
    await importDetails.locator('summary').click();
    const csvName = `Imported ${uniqueTag}`;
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

    // 进入商品详情编辑器补充描述、规格、关联图片并上架
    const productLink = page.getByRole('link', { name: productName }).first();
    await expect(productLink).toBeVisible({ timeout: 15_000 });
    await productLink.click();
    await expect(page).toHaveURL(/\/admin\/products\//);
    await expectNoHorizontalOverflow(page);

    const editorForm = page.locator('form').first();
    await editorForm.getByLabel(/Description|详细描述/i).fill(`Detailed description ${uniqueTag}`);
    await editorForm.getByLabel(/Specification|规格参数/i).fill('Cotton / 320gsm');

    // 添加引导式多规格
    await editorForm.getByRole('button', { name: /Add variant|添加规格/i }).click();
    await editorForm.getByPlaceholder(/Variant name|规格名称/i).last().fill('Size M');
    await editorForm.getByPlaceholder(/^SKU$/i).last().fill(`SKU-M-${uniqueTag}`);
    await editorForm.getByPlaceholder(/Price|价格/i).last().fill('135.00');

    // 勾选刚上传的媒体
    const mediaBox = editorForm
      .locator('label', { hasText: uploadedMediaName })
      .locator('input[type="checkbox"]')
      .first();
    if (await mediaBox.count()) {
      await mediaBox.check({ force: true });
    }

    const [editSaveRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/products/') &&
          (res.request().method() === 'PATCH' || res.request().method() === 'PUT'),
      ),
      editorForm.getByRole('button', { name: /Save product|保存商品/i }).click(),
    ]);
    expect(editSaveRes.ok()).toBe(true);
    const updatedJson = (await editSaveRes.json()) as { data?: { slug?: string } };
    if (updatedJson.data?.slug) productSlug = updatedJson.data.slug;

    const publishBtn = editorForm.getByRole('button', { name: /^Publish$|^上架商品$/i });
    if (await publishBtn.isVisible()) {
      const [pubRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/publish') &&
            res.request().method() === 'POST',
        ),
        publishBtn.click(),
      ]);
      expect(pubRes.ok()).toBe(true);
    }

    tracker.assertClean();
  });

  test('05 - customer pricing group and rule forms', async ({ page }) => {
    const tracker = attachErrorListeners(page);
    await loginAsAdmin(page);
    await page.goto(`/${ADMIN_ENTRY}/pricing`, { waitUntil: 'networkidle' });
    await expectNoHorizontalOverflow(page);

    const groupForm = page.locator('form').first();
    await groupForm.getByLabel(/Group name|分组名称/i).fill(pricingGroupName);
    const [groupRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/pricing-groups') &&
          res.request().method() === 'POST',
      ),
      groupForm.locator('button[type="submit"]').click(),
    ]);
    expect(groupRes.status()).toBe(201);

    // 选择新分组后提交定价规则表单
    const groupSelect = page.getByLabel(/Pricing group|定价分组/i).first();
    const newGroupOption = groupSelect.locator('option', { hasText: pricingGroupName });
    const groupValue = await newGroupOption.getAttribute('value');
    if (groupValue) {
      await groupSelect.selectOption(groupValue);
    }

    const ruleForm = page.locator('form').nth(1);
    const prodSelect = ruleForm.getByLabel(/Product|商品/i).first();
    const prodOption = prodSelect.locator('option', { hasText: productName });
    const prodValue = await prodOption.getAttribute('value');
    if (prodValue) {
      await prodSelect.selectOption(prodValue);
    }
    await ruleForm.getByLabel(/Minimum quantity|最低起批/i).fill('2');
    await ruleForm.getByRole('spinbutton', { name: /Price|价格/i }).fill('99.00');

    const [ruleRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/pricing-groups/') &&
          res.url().includes('/rules') &&
          res.request().method() === 'POST',
      ),
      ruleForm.locator('button[type="submit"]').click(),
    ]);
    expect(ruleRes.status()).toBe(201);

    // 打开商家端一客一价「价格预览」独立弹窗并校验实时报价输出
    await page.getByTestId('pricing-open-preview').click();
    const previewDialog = page.getByTestId('pricing-preview-dialog');
    await expect(previewDialog).toBeVisible();
    const quantityInput = previewDialog.getByRole('spinbutton', { name: /^Quantity$|^数量$/i });
    await quantityInput.fill('2');
    const [previewRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/pricing/preview') &&
          res.request().method() === 'POST',
      ),
      previewDialog.getByRole('button', { name: /Preview price|预览价格/i }).click(),
    ]);
    expect(previewRes.status()).toBe(200);
    await expect(previewDialog.locator('output')).toContainText(/99\.00/);
    await previewDialog.getByRole('button', { name: /Close|关闭/i }).first().click();

    tracker.assertClean();
  });

  test('06 - create public and private albums, attach products, create private share & unlock as visitor', async ({
    page,
    browser,
  }) => {
    test.setTimeout(90_000);
    const tracker = attachErrorListeners(page);
    await loginAsAdmin(page);

    // 1. 通过底部「+」进入相册创建表单并发布一个公开相册
    await page.getByTestId('public-tab-publish').click();
    await page.getByRole('button', { name: /Create album|创建相册|新建相册/i }).click();
    await expect(page).toHaveURL(/\/admin\/albums/);

    const albumForm = page.locator('#admin-album-create-form form');
    await albumForm.locator('input').first().fill(publicAlbumTitle);
    const [pubAlbCreateRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          new URL(res.url()).pathname === '/api/v1/admin/albums' &&
          res.request().method() === 'POST',
      ),
      albumForm.locator('button[type="submit"]').click(),
    ]);
    expect(pubAlbCreateRes.status()).toBe(201);

    await page.getByRole('link', { name: publicAlbumTitle }).first().click();
    await expect(page).toHaveURL(/\/admin\/albums\//);
    const albumEditorForm = page.locator('form').first();
    await albumEditorForm.getByLabel(/Visibility|可见范围/i).selectOption('public');
    await albumEditorForm.getByLabel(/^Description$|^相册描述$|^描述$/i).fill(`Public album desc ${uniqueTag}`);
    await albumEditorForm.getByTestId('album-pick-products').click();
    const albumPicker = page.getByTestId('album-picker-dialog');
    await albumPicker
      .locator('label', { hasText: productName })
      .locator('input[type="checkbox"]')
      .first()
      .check({ force: true });
    await albumPicker.getByTestId('album-picker-confirm').click();

    const [savePubRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/albums/') &&
          (res.request().method() === 'PATCH' || res.request().method() === 'PUT'),
      ),
      albumEditorForm.getByRole('button', { name: /Save album|保存相册/i }).click(),
    ]);
    expect(savePubRes.ok()).toBe(true);
    const savedPubJson = (await savePubRes.json()) as { data?: { slug?: string } };
    publicAlbumSlug = savedPubJson.data?.slug ?? '';

    const publishAlbumBtn = albumEditorForm.getByRole('button', { name: /Publish album|发布相册/i });
    if (await publishAlbumBtn.isVisible()) {
      const [pubBtnRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/publish') &&
            res.request().method() === 'POST',
        ),
        publishAlbumBtn.click(),
      ]);
      expect(pubBtnRes.ok()).toBe(true);
    }

    // 2. 创建并发布一个私密相册 + 生成带密码的一次性分享链接
    await page.goto(`/${ADMIN_ENTRY}/albums`, { waitUntil: 'networkidle' });
    await page.locator('#admin-album-create-form form input').first().fill(privateAlbumTitle);
    await Promise.all([
      page.waitForResponse(
        (res) =>
          new URL(res.url()).pathname === '/api/v1/admin/albums' &&
          res.request().method() === 'POST',
      ),
      page.locator('#admin-album-create-form form button[type="submit"]').click(),
    ]);

    await page.getByRole('link', { name: privateAlbumTitle }).first().click();
    await expect(page).toHaveURL(/\/admin\/albums\//);
    const privEditorForm = page.locator('form').first();
    await privEditorForm.getByLabel(/Visibility|可见范围/i).selectOption('private');
    await privEditorForm.getByTestId('album-pick-products').click();
    const privPicker = page.getByTestId('album-picker-dialog');
    await privPicker
      .locator('label', { hasText: productName })
      .locator('input[type="checkbox"]')
      .first()
      .check({ force: true });
    await privPicker.getByTestId('album-picker-confirm').click();
    await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/albums/') &&
          (res.request().method() === 'PATCH' || res.request().method() === 'PUT'),
      ),
      privEditorForm.getByRole('button', { name: /Save album|保存相册/i }).click(),
    ]);
    const privPubBtn = privEditorForm.getByRole('button', { name: /Publish album|发布相册/i });
    if (await privPubBtn.isVisible()) {
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/publish') &&
            res.request().method() === 'POST',
        ),
        privPubBtn.click(),
      ]);
    }

    // 回到相册管理列表，点击带锁头「私密分享」弹窗生成一次性分享链接
    await page.goto(`/${ADMIN_ENTRY_CODE}/albums`, { waitUntil: 'networkidle' });
    const privRow = page.locator('main ul > li', { hasText: privateAlbumTitle }).first();
    await expect(privRow).toBeVisible();
    await privRow.getByRole('button', { name: /Private share|私密分享/i }).click();

    const shareDialog = page.getByTestId('private-share-dialog');
    await expect(shareDialog).toBeVisible();
    await shareDialog.locator('input[type="password"]').fill(privateSharePassword);
    const [shareRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/share-links') &&
          res.request().method() === 'POST',
      ),
      shareDialog.getByRole('button', { name: /Create one-time link|生成一次性分享链接/i }).click(),
    ]);
    expect(shareRes.status()).toBe(201);
    const shareCode = shareDialog.locator('code').first();
    await expect(shareCode).toBeVisible();
    privateShareUrl = (await shareCode.innerText()).trim();

    // 3. 在独立访客上下文打开私密分享短链（自动跳转至密码解锁页）并提交解锁表单
    const visitorContext = await browser.newContext();
    const visitorPage = await visitorContext.newPage();
    try {
      const parsedShareUrl = new URL(privateShareUrl);
      const sharePath = `${parsedShareUrl.pathname}${parsedShareUrl.search}`;
      await visitorPage.goto(sharePath, { waitUntil: 'networkidle' });
      await visitorPage.waitForURL(/\/shares\//, { timeout: 10_000 }).catch(() => undefined);
      await dismissCookieBannerIfVisible(visitorPage);
      const accessForm = visitorPage.locator('form').first();
      await accessForm.locator('input[type="password"]').fill(privateSharePassword);
      const [unlockRes] = await Promise.all([
        visitorPage.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/public/share-link-access') &&
            res.request().method() === 'POST',
        ),
        accessForm.locator('button[type="submit"]').click(),
      ]);
      expect(unlockRes.ok()).toBe(true);
      await expect(visitorPage.getByText(privateAlbumTitle).first()).toBeVisible({ timeout: 10_000 });
    } finally {
      await visitorContext.close();
    }

    tracker.assertClean();
  });

  test('07 - admin coupon form and full buyer public forms (cookie, search, album inquiry/comment, order/pay, user settings)', async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    const tracker = attachErrorListeners(page);
    await loginAsAdmin(page);

    // 1. 商家端创建优惠券并测试启停按钮
    await page.goto(`/${ADMIN_ENTRY}/orders`, { waitUntil: 'networkidle' });
    await page.getByRole('tab', { name: /Coupons|优惠券/i }).click();
    const couponForm = page.locator('form').first();
    await couponForm.getByLabel(/^Code$|^券码$/i).fill(couponCode);
    await couponForm.getByLabel(/Discount value|优惠数值/i).fill('10.00');
    await couponForm.getByLabel(/Minimum subtotal|最低小计/i).fill('20.00');

    const nowIso = new Date(Date.now() - 60_000).toISOString().slice(0, 16);
    const endIso = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString().slice(0, 16);
    const dateInputs = couponForm.locator('input[type="datetime-local"]');
    await dateInputs.nth(0).fill(nowIso);
    await dateInputs.nth(1).fill(endIso);

    const [couponCreateRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/admin/coupons') &&
          res.request().method() === 'POST',
      ),
      couponForm.locator('button[type="submit"]').click(),
    ]);
    expect(couponCreateRes.status()).toBe(201);
    await expect(page.getByText(couponCode).first()).toBeVisible();

    // 2. 全新访客上下文：跑通买家公开端全部交互表单
    const buyerContext = await browser.newContext();
    const buyerPage = await buyerContext.newPage();
    const buyerTracker = attachErrorListeners(buyerPage);
    try {
      if (!productSlug) {
        const prodsRes = await page.request.get('/api/v1/public/products');
        if (prodsRes.ok()) {
          const prodsJson = (await prodsRes.json()) as { data?: { items?: Array<{ slug?: string; name?: string }> } | Array<{ slug?: string; name?: string }> };
          const items = Array.isArray(prodsJson.data) ? prodsJson.data : prodsJson.data?.items;
          const firstProd = items?.[0];
          if (firstProd?.slug) {
            productSlug = firstProd.slug;
            productName = firstProd.name ?? '';
            const prodDetailRes = await page.request.get(`/api/v1/public/products/${productSlug}`);
            if (prodDetailRes.ok()) {
              const prodDetail = (await prodDetailRes.json()) as { data?: { relatedAlbums?: Array<{ slug?: string; title?: string }> } };
              const rel = prodDetail.data?.relatedAlbums?.[0];
              if (rel?.slug) {
                publicAlbumSlug = rel.slug;
                publicAlbumTitle = rel.title ?? '';
              }
            }
          }
        }
      }
      if (!publicAlbumSlug) {
        const albumsRes = await page.request.get('/api/v1/public/albums');
        if (albumsRes.ok()) {
          const albumsJson = (await albumsRes.json()) as { data?: Array<{ slug?: string; title?: string }> };
          const firstAlbum = albumsJson.data?.[0];
          if (firstAlbum?.slug) {
            publicAlbumSlug = firstAlbum.slug;
            publicAlbumTitle = firstAlbum.title ?? '';
          }
        }
      }

      // 首页 Cookie 横幅与顶部搜索表单
      await buyerPage.goto('/', { waitUntil: 'networkidle' });
      await dismissCookieBannerIfVisible(buyerPage);
      const homeOnboarding = buyerPage.getByTestId('visitor-onboarding-drawer');
      if (await homeOnboarding.isVisible({ timeout: 2000 }).catch(() => false)) {
        await homeOnboarding.locator('button[type="submit"]').click();
        await expect(homeOnboarding).toBeHidden({ timeout: 5000 }).catch(() => undefined);
      }
      const searchForm = buyerPage.locator('form[role="search"]');
      if (productName && (await searchForm.count())) {
        await searchForm.locator('input[name="q"]').fill(productName);
        await searchForm.locator('button[type="submit"]').click();
        await expect(buyerPage).toHaveURL(/\/catalog/);
        await expect(buyerPage.getByText(productName).first()).toBeVisible({ timeout: 10_000 });
      }

      // 公开相册详情：互动点赞、联系询价表单、评论表单
      await buyerPage.goto(`/albums/${publicAlbumSlug}`, { waitUntil: 'networkidle' });
      await dismissCookieBannerIfVisible(buyerPage);
      await expectNoHorizontalOverflow(buyerPage);
      const albumOnboarding = buyerPage.getByTestId('visitor-onboarding-drawer');
      if (await albumOnboarding.isVisible({ timeout: 2000 }).catch(() => false)) {
        await albumOnboarding.locator('button[type="submit"]').click();
        await expect(albumOnboarding).toBeHidden({ timeout: 5000 }).catch(() => undefined);
      }

      const likeBtn = buyerPage.getByRole('button', { name: /Like|点赞/i }).first();
      if (await likeBtn.isVisible()) {
        await likeBtn.click();
      }

      await dismissCookieBannerIfVisible(buyerPage);
      await dismissPwaBannerIfVisible(buyerPage);
      const sendInquiryToggle = buyerPage.locator('[data-testid="inquiry-banner"] > summary').first();
      await sendInquiryToggle.click();
      const inquiryForm = buyerPage.locator('form').filter({
        has: buyerPage.locator('input[name="contact"]'),
      });
      await inquiryForm.locator('input[name="name"]').fill(`Inquiry ${uniqueTag}`);
      await inquiryForm.locator('input[name="contact"]').fill(inquiryContact);
      await inquiryForm.locator('textarea[name="message"]').fill(`Interested in ${productName}`);
      const [leadRes] = await Promise.all([
        buyerPage.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/public/leads') &&
            res.request().method() === 'POST',
        ),
        inquiryForm.locator('button[type="submit"]').click(),
      ]);
      expect(leadRes.status()).toBe(201);

      const commentDetails = buyerPage.locator('details').filter({
        hasText: /Comments|评论|Add a comment|写评论/i,
      }).first();
      if (await commentDetails.count()) {
        await commentDetails.locator('summary').click();
      }
      const commentForm = buyerPage.locator('form').filter({
        has: buyerPage.getByRole('button', { name: /Submit comment|提交评论|发表评论/i }),
      });
      await commentForm.getByLabel(/Name|名称|昵称/i).fill(commentDisplayName);
      await commentForm.getByLabel(/Comment|评论/i).fill(`Great quality ${uniqueTag}`);
      const [commentRes] = await Promise.all([
        buyerPage.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/public/comments') &&
            res.request().method() === 'POST',
        ),
        commentForm.locator('button[type="submit"]').click(),
      ]);
      expect(commentRes.status()).toBe(201);

      // 公开商品详情：提交订单表单（带优惠券）并跳往订单支付页
      await buyerPage.goto(`/products/${productSlug}?album=${encodeURIComponent(publicAlbumSlug)}`, {
        waitUntil: 'networkidle',
      });
      await dismissCookieBannerIfVisible(buyerPage);
      await dismissPwaBannerIfVisible(buyerPage);
      if ((buyerPage.viewportSize()?.width ?? 0) >= 390) {
        await expectNoHorizontalOverflow(buyerPage);
      }

      const orderForm = buyerPage.locator('form').filter({
        has: buyerPage.getByRole('button', { name: /Submit order|提交订单/i }),
      });
      await orderForm.getByLabel(/Quantity|数量/i).first().fill('2');
      const nameOpt = orderForm.getByLabel(/Name \(optional\)|姓名（选填）|称呼/i);
      if (await nameOpt.count()) await nameOpt.fill(`Buyer ${uniqueTag}`);
      const couponInput = orderForm.getByLabel(/Coupon code|优惠码/i);
      if (await couponInput.count()) await couponInput.fill(couponCode);
      await orderForm.getByLabel(/Contact details|联系方式/i).fill(`buyer-${uniqueTag}@example.com`);
      const orderConsent = orderForm.locator('input[type="checkbox"]');
      if (await orderConsent.count()) {
        await orderConsent.first().check();
      }

      const [orderRes] = await Promise.all([
        buyerPage.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/public/orders') &&
            res.request().method() === 'POST',
        ),
        orderForm.locator('button[type="submit"]').click(),
      ]);
      expect(orderRes.status()).toBe(201);
      const orderPayload = (await orderRes.json()) as { data?: { orderNumber?: string; id?: string } };
      orderNumber = orderPayload.data?.orderNumber ?? orderPayload.data?.id ?? '';

      const payLink = buyerPage.getByRole('link', { name: /View payment status|查看支付状态/i });
      await expect(payLink).toBeVisible();
      await payLink.click();
      await expect(buyerPage).toHaveURL(/\/orders\//);
      await expectNoHorizontalOverflow(buyerPage);

      // 买家「我的设置 /settings」-> 触发站内身份初始化 + 全量交互控件
      await buyerPage.goto('/settings', { waitUntil: 'networkidle' });
      await dismissCookieBannerIfVisible(buyerPage);
      await dismissPwaBannerIfVisible(buyerPage);
      const onboardingDrawer = buyerPage.getByTestId('visitor-onboarding-drawer');
      if (await onboardingDrawer.isVisible().catch(() => false)) {
        await onboardingDrawer.getByRole('button', { name: /Regenerate|换一个/i }).click();
        await onboardingDrawer.locator('input[autocomplete="email"]').fill(`social-${uniqueTag}@example.com`);
        await onboardingDrawer.locator('button[type="submit"]').click();
        await expect(onboardingDrawer).toBeHidden();
      }
      await expectNoHorizontalOverflow(buyerPage);

      // 1) 昵称表单
      const nickInput = buyerPage.locator('#profile-display-name');
      if (await nickInput.count()) {
        await nickInput.fill(`User.${uniqueTag.slice(0, 6)}`);
        const [nickRes] = await Promise.all([
          buyerPage.waitForResponse(
            (res) =>
              res.url().includes('/api/v1/social/me') &&
              res.request().method() === 'PATCH',
          ),
          buyerPage.getByRole('button', { name: /^Save$|^保存$/i }).click(),
        ]);
        expect(nickRes.ok()).toBe(true);
      }

      // 2) 外观深浅色与主题色选择器 + 重置主题色
      const appearanceGroup = buyerPage
        .getByRole('group')
        .filter({ has: buyerPage.getByRole('button', { name: /Dark|深色/i }) })
        .first();
      await appearanceGroup.getByRole('button', { name: /Dark|深色/i }).click();
      const colorPickers = buyerPage.locator('input[type="color"]');
      if ((await colorPickers.count()) >= 2) {
        await colorPickers.first().fill('#1f7a5a');
        const resetThemeBtn = buyerPage.getByRole('button', { name: /Reset|重置/i }).first();
        if (await resetThemeBtn.isVisible()) await resetThemeBtn.click();
      }

      // 3) 社媒外链新增与删除
      const socialHandleInput = buyerPage.getByPlaceholder(/Handle|URL|账号或链接/i);
      if (await socialHandleInput.count()) {
        await socialHandleInput.fill(`https://example.com/${uniqueTag}`);
        const [addSocialRes] = await Promise.all([
          buyerPage.waitForResponse(
            (res) =>
              res.url().includes('/api/v1/social/me') &&
              res.request().method() === 'PATCH',
          ),
          buyerPage.getByRole('button', { name: /^Add$|^添加$/i }).click(),
        ]);
        expect(addSocialRes.ok()).toBe(true);
        const removeBtn = buyerPage.getByRole('button', { name: /Remove|Delete|移除|删除/i }).first();
        if (await removeBtn.isVisible()) {
          await removeBtn.click();
        }
      }

      // 4) 导出个人数据与重置 Cookie 同意
      const exportBtn = buyerPage.getByTestId('settings-export-data');
      if (await exportBtn.count()) {
        await Promise.all([
          buyerPage.waitForResponse((res) => res.url().includes('/api/v1/social/me/export')),
          exportBtn.click(),
        ]);
      }

      const resetCookieBtn = buyerPage.getByRole('button', { name: /Reset cookie|重置 Cookie/i });
      if (await resetCookieBtn.count()) {
        await resetCookieBtn.click();
      }
      await expect(buyerPage.locator('#push-alerts-switch')).toBeVisible();

      buyerTracker.assertClean();
    } finally {
      await buyerContext.close();
    }

    tracker.assertClean();
  });

  test('08 - seller comment moderation, lead triage, order status & cleanup', async ({ page }) => {
    const tracker = attachErrorListeners(page);
    await loginAsAdmin(page);

    // 1. 评论审核：切换到全部或待审核，通过刚提交的评论
    await page.goto(`/${ADMIN_ENTRY}/comments`, { waitUntil: 'networkidle' });
    const commentFilterCard = page.locator('details[data-slot="filter-card"]').first();
    if (await commentFilterCard.count()) {
      await commentFilterCard.locator('summary').click();
    }
    await page.locator('select').first().selectOption('all');
    const commentItem = page.locator('li', { hasText: commentDisplayName }).first();
    await expect(commentItem).toBeVisible({ timeout: 10_000 });
    const approveBtn = commentItem.getByRole('button', { name: /Approve|通过/i });
    if (await approveBtn.isVisible()) {
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/approve') &&
            res.request().method() === 'POST',
        ),
        approveBtn.click(),
      ]);
    }

    // 2. 线索收件箱：补充跟进备注与状态更新
    await page.goto(`/${ADMIN_ENTRY}/leads`, { waitUntil: 'networkidle' });
    const leadItem = page.locator('li', { hasText: inquiryContact }).first();
    await expect(leadItem).toBeVisible({ timeout: 10_000 });
    const leadTextarea = leadItem.locator('textarea').first();
    await leadTextarea.fill(`Followed up ${uniqueTag}`);
    const contactedBtn = leadItem.getByRole('button', { name: /Contacted|已联系/i }).first();
    if (await contactedBtn.isVisible()) {
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/admin/leads/') &&
            res.request().method() === 'PATCH',
        ),
        contactedBtn.click(),
      ]);
    }

    // 3. 订单管理：搜索刚下单号、查看订单明细抽屉并停用测试优惠券
    await page.goto(`/${ADMIN_ENTRY}/orders`, { waitUntil: 'networkidle' });
    if (orderNumber) {
      await page.getByPlaceholder(/Search|搜索/i).fill(orderNumber);
    }
    const viewDetailsBtn = page.getByRole('button', { name: /View details|查看明细/i }).first();
    if (await viewDetailsBtn.isVisible()) {
      await viewDetailsBtn.click();
      await page.getByRole('button', { name: /Close|关闭/i }).first().click();
    }
    await page.getByRole('tab', { name: /Coupons|优惠券/i }).click();
    const couponRow = page.locator('li', { hasText: couponCode }).first();
    const disableBtn = couponRow.getByRole('button', { name: /Disable|停用/i });
    if (await disableBtn.isVisible()) {
      await disableBtn.click();
    }

    tracker.assertClean();
  });
});
