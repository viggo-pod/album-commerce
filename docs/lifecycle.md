# album-commerce 全量交互生命周期（Lifecycle）

本文档记录 `album-commerce` 商家端与用户端的完整业务交互链、`useConfirm()` 二次确认策略及端到端验证覆盖范围，作为交互路径与验收基准。

- 循环链路统一列至回到循环起点（如 `草稿 - 发布 - 归档 - 草稿`）。
- `[确认]`：触发统一 `useConfirm()` 二次确认弹窗（不可回撤操作使用 `destructive` 变体或关键字输入确认）。
- `[直行]`：高频常规流转操作，无确认弹窗，点击后直接执行。

---

## 1. 商家端核心业务交互链

### 1.1 相册生命周期与状态流转（`LC-ALBUM-01`）
- 创建相册（草稿） - 发布`[直行]` - 相册归档`[确认]` - 转为草稿`[直行]` - 发布`[直行]`
- 编辑相册（草稿/发布/归档） - 保存修改 - 发布`[直行]` / 相册归档`[确认]` / 转为草稿`[直行]`
- 相册（草稿/发布/归档） - 删除进回收站`[确认]` - 回收站恢复（强制转为归档） - 转为草稿`[直行]` - 发布`[直行]`
- 相册（回收站） - 彻底清理`[确认]`（不可回撤终点）

### 1.2 相册分享路径与实时控制（`LC-SHARE-01`）
- **公开相册**：相册发布（`visibility=public`） - 列表/动态页点击「分享」 - 生成固定 Base62 短链（`/to?code=`，基于 `album.slug`）与分享海报 - 访客访问短链跳转 `/albums/:slug?entry=share`（沉浸模式：隐藏顶栏与底栏，右下角常驻圆形「进入相册站点」入口跳转 `/`，下拉显示同样式圆形「返回顶部」；站内直接访问 `/albums/:slug` 保持原有顶栏与底栏不变）
- **状态实时拦截**：当相册在后台流转为 `draft` / `archived` 或软删除后，列表/动态页分享按钮置灰禁用（`disabled`），服务端 `/api/v1/public/short-links/:code` 与 `/api/v1/public/albums/:slug` 返回 `404`；`/to?code=` 重定向至站点模拟 404 降级页（`/unavailable`，沉浸模式），详情页与降级页统一展示「相册未开放，请联系站长」
- **私密相册**：相册发布（`visibility=private`） - 列表/动态页点击带锁头「私密分享」 - 弹窗配置（默认 7 天可调有效期 1-365 天 + 可选密码 + 客户定价组） - 生成一次性私密短链（零明文入库，`short_links` 不保存私密 token，`/to?code=` 按 `SHA-256(code)` 直查 `album_share_links.token_hash` 兑现） - 访客访问短链跳转 `/shares/:id?entry=share`（沉浸解锁页） - 提交口令兑换（写入多相册隔离 `album_share_access` 会话 Cookie，解锁第二本私密相册不覆盖第一本） - 跳转 `/albums/:slug?entry=share` 沉浸浏览私密相册
- **私密链接与会话吊销**：私密分享弹窗列表吊销私密链接`[确认]`、相册由 `private` 切为 `public` 保存`[确认]`、相册到期自动归档、修改/延长相册有效期、或执行 `archived` / `published` -> `draft` 均会同事务吊销全部未作废私链与已兑换会话（`/to?code=` 实时跳转 `/unavailable` 提示「相册未开放，请联系站长」，已过期未归档相册禁止新建私密分享）
- **未发布相册**：`draft` / `archived` 状态 - 列表/动态页分享与私密分享按钮置灰禁用（提示仅已发布相册可分享）

### 1.3 商品生命周期与批量操作（`LC-PRODUCT-01`）
- 创建商品（草稿） / Excel 批量导入预览与执行（草稿） - 发布`[直行]` - 单个商品归档`[直行]` - 转为草稿`[直行]` - 发布`[直行]`
- 勾选多个非归档商品 - 批量上架（发布）`[确认]` / 批量下架（转为草稿）`[确认]`
- 勾选多个商品 - 批量改价预览 - 应用调价`[确认]` - 回滚调价`[确认]`
- 商品（草稿/发布/归档） - 删除进回收站`[确认]` - 回收站恢复（强制转为归档） - 转为草稿`[直行]` - 发布`[直行]`
- 商品（回收站） - 彻底清理`[确认]`（不可回撤终点）

### 1.4 媒体素材生命周期（`LC-MEDIA-01`）
- 上传图片/视频（转码就绪，默认 `published`） - 编辑信息/切换发布状态（草稿/已发布/已归档） - 删除进回收站`[确认]` - 回收站恢复（强制转为归档） - 切换为草稿/已发布
- 媒体（回收站） - 彻底清理`[确认]`（不可回撤终点）

### 1.5 订单 - 接单 - 登记付款 - 撤销付款与优惠券闭环（`LC-ORDER-01`）
- **线上/线下接单流**：访客提交订单（`submitted` + `unpaid`） - 商家端订单页接单`[直行]` / 动态流快捷接单`[直行]`（`accepted`）
- **取消订单流**：待接单且未付款订单（`submitted` + `unpaid`/`failed`） - 取消订单`[确认]`（`cancelled` 终态，用户端 `/orders/:id` 同步展示订单已取消提示）
- **线下现金收款与撤销闭环**：未取消且未付款订单 - 登记线下收款`[确认]`（`paid` + `cash`，此时前端隐藏取消按钮且后端拒绝取消） - 撤销付款`[确认]`（恢复 `unpaid`，重新开放取消/在线支付/接单，写入 `order.payment.cash_revoked` 审计）
- **线上 Stripe 收款流**：未取消且未付款订单 - 用户在 `/orders/:id` 发起在线支付 - 跳转 Stripe Checkout - Webhook 回调确认（`pending` -> `paid` / `failed`） - 页面轮询同步结果
- **优惠券管理**：创建优惠券（固定规则，不支持编辑） - 停用`[直行]` / 启用`[直行]` / 永久删除`[确认]`（不可回撤终点）

### 1.6 评论审核、询价线索与店铺治理（`LC-MODERATION-01`）
- **评论审核**：访客提交评论（`pending`） - 商家审核通过（`approved`）`[直行]` / 隐藏（`hidden`）`[直行]` - 审核通过`[直行]`
- **评论删除与恢复**：评论（任意状态） - 删除评论`[确认]`（`deleted`） - 恢复评论`[直行]`（回到 `pending`/`approved`/`hidden`）
- **询价线索**：访客提交询价（`new`） - 切换为已联系（`contacted`） / 关闭（`closed`） - 回退为未联系（`new`）
- **询价删除与回收站恢复**：询价线索 - 删除询价（进回收站）`[确认]` - 回收站恢复到原关联商品/相册`[直行]`（若关联商品或相册已被删除或永久删除，恢复按钮置灰禁用并标注「不可恢复」） - 回收站彻底清理`[确认]`（不可回撤终点）
- **管理员登录与店铺设置**：管理员登录（`/:entryCode/login`） - 修改店铺品牌/备案/功能开关/主题/客户定价组 - 退出登录 - 管理员登录

### 1.7 一客一价与预览价格（`LC-PRICING-01`）
- **商家端定价与预览**：进入 `/:entryCode/pricing` - 通过 `SelectWithAdd` 弹窗新建客户定价分组`[直行]` - 选择商品/规格并配置起批量、生效价与时间窗保存规则`[直行]` - 在试算区填写数量点击「预览价格」调用 `/api/v1/admin/pricing/preview` 展示分组单价与小计 - 删除规则`[直行]`
- **用户端预览价格**：访客在相册详情（`/albums/:slug`，含私密分享绑定定价组）或商品详情（`/products/:slug`）选择规格与数量（支持多规格混批） - 点击「预览价格」调用 `/api/v1/public/pricing/preview` 展示实时单价与小计

---

## 2. 用户端交互链

### 2.1 搜款与目录浏览（`LC-PUBLIC-01`）
- 首页搜款（`/`） - 关键词/以图搜款/分类/日期/排序筛选 - 商品详情（`/products/:slug`） - 分享短链 / 提交订单 / 提交询价
- 店铺动态（`/feed`） - 浏览动态 - 公开相册详情（`/albums/:slug`） / 公开商品详情（`/products/:slug`）
- 大图浏览与下载：相册/商品详情点击图片打开 `ImageViewer` - 放大浏览 / 单图下载

### 2.2 匿名访客身份与社交（`LC-VISITOR-01`）
- 首次访问弹窗引导 / 个人设置（`/settings`） - 创建或编辑访客昵称与联系方式 - 点赞/收藏/评论
- 个人设置（`/settings`） - 开启/退订 Web Push 上新通知
- 个人设置（`/settings`） - 注销站内身份（`Delete Identity`）`[确认 + 关键字输入]`（不可回撤终点，清空本地凭据与缓存并重置为新访客）

### 2.3 合规、静态页与 PWA 离线壳（`LC-COMPLIANCE-01`）
- 底部 Cookie 同意横幅 - 接受/拒绝偏好保存
- 页脚/设置页入口 - 隐私政策（`/privacy`） / 服务条款（`/terms`）
- 502 维护全屏蒙版降级提示
- PWA Manifest（`/manifest.webmanifest`）、Service Worker 缓存边界（不缓存 `/api/*` 与 `/media/*`）、离线模式提示与安装提示拦截

---

## 3. 二次确认策略汇总

| 策略类型 | 覆盖操作 |
| :--- | :--- |
| **`[确认]`（带二次确认弹窗）** | 取消订单、登记线下收款、撤销付款、批量上下架、批量改价应用与回滚、相册归档、相册由私密切公开（永久吊销私链与会话）、删除相册/商品/媒体/评论/询价、吊销私密分享链接、回收站彻底清理（`purge`，列表页与存储卡片两处）、优惠券永久删除、用户端注销身份（含关键字输入确认） |
| **`[直行]`（高频无弹窗）** | 接单、动态流快捷接单、单个商品归档、相册/商品发布、相册/商品转为草稿、回收站恢复、评论通过/隐藏/恢复、询价状态切换、优惠券启停 |

---

## 4. 工程锚点索引

| 链路 ID | 核心代码入口（Web / API） | E2E 验收用例 |
| :--- | :--- | :--- |
| `LC-ALBUM-01` | `apps/web/admin/pages/AdminAlbumsPage.tsx`、`AdminAlbumEditorPage.tsx`；`apps/api/src/modules/albums.ts`、`album-lifecycle.ts`、`storage-lifecycle.ts` | `e2e/v1-current-full-journey.spec.ts` (`02`, `04`) |
| `LC-SHARE-01` | `apps/web/public/pages/ShortLinkRedirectPage.tsx`、`PrivateShareAccessPage.tsx`、`AlbumDetailPage.tsx`；`apps/api/src/modules/short-links.ts`、`private-album-shares.ts` | `e2e/v1-current-full-journey.spec.ts` (`02`, `05`) |
| `LC-PRODUCT-01` | `apps/web/admin/pages/AdminProductsPage.tsx`、`AdminProductEditorPage.tsx`；`apps/api/src/modules/products.ts`、`catalog-imports.ts`、`pricing.ts` | `e2e/v1-current-full-journey.spec.ts` (`02`, `04`, `07`) |
| `LC-MEDIA-01` | `apps/web/admin/pages/AdminRecycleBinPage.tsx`；`apps/api/src/modules/media.ts`、`media-resumable-routes.ts`、`video-transcoding.ts` | `e2e/v1-current-full-journey.spec.ts` (`02`, `04`) |
| `LC-ORDER-01` | `apps/web/admin/pages/AdminOrdersPage.tsx`、`AdminFeedPage.tsx`、`apps/web/public/pages/OrderPaymentPage.tsx`；`apps/api/src/modules/orders.ts`、`payments.ts`、`store-operations.ts` | `e2e/v1-current-full-journey.spec.ts` (`06`) |
| `LC-MODERATION-01` | `apps/web/admin/pages/AdminCommentsPage.tsx`、`AdminLeadsPage.tsx`、`AdminSettingsPage.tsx`、`AdminLoginPage.tsx`；`apps/api/src/modules/engagement.ts`、`leads.ts`、`settings.ts`、`auth.ts` | `e2e/v1-current-full-journey.spec.ts` (`02`, `08`) |
| `LC-PRICING-01` | `apps/web/admin/features/pricing.tsx`、`apps/web/public/pages/shared.tsx`；`apps/api/src/modules/pricing.ts` | `e2e/customer-pricing.spec.ts`、`e2e/all-interactive-forms.spec.ts` (`05`)、`e2e/v1-current-full-journey.spec.ts` (`02`) |
| `LC-PUBLIC-01` | `apps/web/public/pages/StoreHomePage.tsx`、`CatalogPage.tsx`、`ProductDetailPage.tsx`、`AlbumDetailPage.tsx`；`apps/api/src/modules/product-search.ts` | `e2e/smoke.spec.ts`、`e2e/v1-current-full-journey.spec.ts` (`01`) |
| `LC-VISITOR-01` | `apps/web/public/pages/shared.tsx`；`apps/api/src/modules/social.ts`、`notifications.ts`、`privacy.ts` | `e2e/v1-current-full-journey.spec.ts` (`01`, `08`) |
| `LC-COMPLIANCE-01` | `apps/web/public/pages/LegalPage.tsx`、`apps/web/src/pwa.tsx`；`apps/api/src/modules/settings.ts` | `e2e/pwa.spec.ts`、`e2e/scope.spec.ts`、`e2e/v1-current-full-journey.spec.ts` (`01`, `03`, `09`) |
