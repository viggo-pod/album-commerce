# 单店隐私与数据控制

当前实现覆盖 album-commerce 的单店 Web 独立站，不建立多租户组织切换或员工 CRM；媒体存储支持本地卷或可选的私有 S3 兼容对象存储 / Cloudflare R2。

## 数据导出

管理员登录后可访问 `GET /api/v1/admin/privacy/export`，导出当前账户、当前单店、设备摘要、素材元数据、匿名访客事件、店铺设置、隐私同意记录、删除请求和审计事件。导出不包含密码哈希、会话令牌、Cookie、原始 IP 或 User-Agent；审计摘要中的同类字段统一替换为 `[REDACTED]`。

## 隐私同意与删除

- `POST /api/v1/admin/privacy/consents` 记录隐私政策或服务条款版本，并写入审计日志。
- `POST /api/v1/admin/privacy/deletion-requests` 创建删除申请，默认保留期为 30 天。
- `POST /api/v1/admin/privacy/deletion-requests/:requestId/confirm` 要求输入 `DELETE ACCOUNT`；确认后账户所属单店进入冻结状态并记录计划删除时间。
- `POST /api/v1/admin/privacy/deletion-requests/:requestId/cancel` 在保留期内取消申请并恢复单店。
- `GET /api/v1/admin/privacy/status` 返回当前同意、删除请求和隐私控制说明。

媒体删除继续使用已有的回收站、保留期和备份门禁；删除申请不会绕过这些防误删边界。

## 安全边界

敏感接口使用 HttpOnly 会话 Cookie、可信 Origin 校验和脱敏日志。浏览器端仅请求用户主动选择文件所需的文件选择器权限，不请求相机、麦克风、定位或原生平台权限。生产部署必须通过 TLS 暴露 API；本地开发仍只绑定 loopback。匿名访客只保留哈希身份关联的聚合事件，不保存原始 IP 或设备指纹。
