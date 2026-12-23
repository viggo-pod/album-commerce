import type { Locale } from '@album-commerce/contracts';

export type LegalEdition = 'global' | 'cn';

export interface LegalSection {
  id: string;
  heading: string;
  paragraphs: readonly string[];
}

export interface CollectedInfoItem {
  scene: string;
  fields: string;
  sensitive: string;
  purpose: string;
  retention: string;
}

export interface ThirdPartySharingItem {
  recipient: string;
  purpose: string;
  fields: string;
  method: string;
  policyUrl: string;
}

export interface LegalChecklists {
  mainTabLabel: string;
  collectedTabLabel: string;
  collectedIntro: string;
  collectedColumns: {
    scene: string;
    fields: string;
    sensitive: string;
    purpose: string;
    retention: string;
  };
  collectedItems: readonly CollectedInfoItem[];
  thirdPartyTabLabel: string;
  thirdPartyIntro: string;
  sdkDeclarationTitle: string;
  sdkDeclarationBody: string;
  thirdPartyColumns: {
    recipient: string;
    purpose: string;
    fields: string;
    method: string;
    policyUrl: string;
  };
  thirdPartyItems: readonly ThirdPartySharingItem[];
}

export interface LegalDocument {
  title: string;
  effectiveLabel: string;
  updatedLabel: string;
  intro: string;
  sections: readonly LegalSection[];
  checklists?: LegalChecklists;
}

// 统一维护生效与更新日期以及共用表头与清单片段，确保国内与国际版本结构、条款一一对应
const LEGAL_EFFECTIVE_LABEL_ZH = '生效日期：2026年12月10日';
const LEGAL_UPDATED_LABEL_ZH = '最近更新：2026年12月10日';
const LEGAL_EFFECTIVE_LABEL_EN = 'Effective Date: December 10, 2026';
const LEGAL_UPDATED_LABEL_EN = 'Last Updated: December 10, 2026';

const ZH_COLLECTED_COLUMNS = {
  scene: '业务场景',
  fields: '收集信息字段',
  sensitive: '是否敏感信息',
  purpose: '处理目的',
  retention: '保存期限',
} as const;

const EN_COLLECTED_COLUMNS = {
  scene: 'Scenario',
  fields: 'Data Fields',
  sensitive: 'Sensitive?',
  purpose: 'Purpose',
  retention: 'Retention',
} as const;

const ZH_THIRD_PARTY_COLUMNS = {
  recipient: '服务商/合作方',
  purpose: '处理目的',
  fields: '涉及信息种类',
  method: '处理方式',
  policyUrl: '官网与规则说明',
} as const;

const EN_THIRD_PARTY_COLUMNS = {
  recipient: 'Provider / Sub-processor',
  purpose: 'Purpose',
  fields: 'Information Involved',
  method: 'Processing & Safeguards',
  policyUrl: 'Reference / Policy',
} as const;

const ZH_PRIVACY_SHARED_SECTIONS = {
  checklist: {
    id: 'checklist',
    heading: '二、已收集个人信息清单',
    paragraphs: [
      '各业务场景收集个人信息的具体字段、敏感属性、处理目的及保存期限见《已收集个人信息清单》。',
    ],
  },
  cookies: {
    id: 'cookies',
    heading: '三、Cookie 与同类技术',
    paragraphs: [
      '1. 必要类 Cookie 与本地存储：用于维持安全运行、登录验证、基础互动状态、语言显示偏好及浏览器本地个性化设置缓存；清除或禁用可能导致登录态或偏好无法保留。',
      '2. 非必要统计与上新提醒：本站点不开展跨站广告追踪或个性化画像；非必要匿名统计默认关闭并在获得同意后启用，新品上新提醒默认开启，您可随时在「个人中心」撤回同意或退订。',
    ],
  },
  updates: {
    id: 'updates',
    heading: '八、政策更新',
    paragraphs: [
      '本站点可根据业务调整修订本政策并更新生效日期，修订内容自公布之日起生效。',
    ],
  },
  contact: {
    id: 'contact',
    heading: '九、联系我们',
    paragraphs: [
      '本政策相关事宜或个人信息权利请求，可通过【隐私保护联系邮箱】或【联系地址】联系本站点。',
    ],
  },
} as const;

const EN_PRIVACY_SHARED_SECTIONS = {
  checklist: {
    id: 'checklist',
    heading: '2. Collected Information Checklist',
    paragraphs: [
      'Data fields, sensitivity status, purposes, and retention periods for each scenario are set out in the Collected Info Checklist.',
    ],
  },
  cookies: {
    id: 'cookies',
    heading: '3. Cookies and Similar Technologies',
    paragraphs: [
      '1. Necessary Cookies and Local Storage (Default On): Maintain site security, login authentication, interaction state, language and display preferences, and browser-cached personalization settings; clearing or disabling them may prevent login states or preferences from persisting.',
      '2. Non-Essential Analytics and Arrival Alerts: The Site does not deploy cross-site ad tracking or profiling. Non-essential anonymous statistics remain off by default until opt-in, while new arrival alerts default to enabled and may be withdrawn or unsubscribed anytime on the Profile / Me page.',
    ],
  },
  updates: {
    id: 'updates',
    heading: '8. Policy Updates',
    paragraphs: [
      'The Site may revise this Policy according to business adjustments with an updated effective date; revisions take effect upon publication.',
    ],
  },
  contact: {
    id: 'contact',
    heading: '9. Contact Us',
    paragraphs: [
      'For inquiries or data subject rights requests regarding this Policy, contact [Privacy Contact Email] or [Mailing Address].',
    ],
  },
} as const;

function buildZhCollectedItems(
  orderItem: CollectedInfoItem,
): readonly CollectedInfoItem[] {
  return [
    {
      scene: '公开相册浏览、点赞收藏与相册转存',
      fields: '检索关键词、匿名互动标识、点赞收藏与转存状态',
      sensitive: '否',
      purpose: '返回匹配公开商品并维持点赞收藏与转存状态',
      retention: '持续保留至访客主动注销站内身份或清除浏览器数据',
    },
    {
      scene: '个人资料、社媒名片',
      fields: '访客昵称、社媒或联系名片',
      sensitive: '否',
      purpose: '展示社媒名片及辅助预填联系方式',
      retention: '持续保留至访客主动删除或在「个人中心」页面点击即时注销',
    },
    {
      scene: '以图搜款',
      fields: '访客提交的参考商品图片',
      sensitive: '否',
      purpose: '用于当次请求中的相似商品匹配',
      retention: '匹配处理结束后清理',
    },
    orderItem,
    {
      scene: '商家管理账号登录会话',
      fields: '登录邮箱或手机号码、登录密码及会话状态',
      sensitive: '是',
      purpose: '后台身份认证与权限控制',
      retention: '商家数据持续保留',
    },
    {
      scene: '上新通知与匿名统计',
      fields: '浏览器通知订阅标识、订阅语言偏好及不含个人身份的商品浏览汇总计数',
      sensitive: '否',
      purpose: '按所选语言偏好发送已订阅的新品通知及统计公开商品热度',
      retention: '退订或注销站内身份后立即停止通知',
    },
  ];
}

function buildEnCollectedItems(
  orderItem: CollectedInfoItem,
): readonly CollectedInfoItem[] {
  return [
    {
      scene: 'Public Browsing, Likes, Favorites & Saved Albums',
      fields: 'Search terms, anonymous interaction identifier, likes/favorites/saved albums',
      sensitive: 'No',
      purpose: 'Display catalog content and preserve likes, favorites, and saved albums',
      retention: 'Retained persistently until deleted or cleared by the visitor via instant identity deletion',
    },
    {
      scene: 'Personal Profile & Social Contact Card',
      fields: 'Nickname, published social/contact handles',
      sensitive: 'No',
      purpose: 'Display personal contact card and pre-fill inquiry contacts',
      retention: 'Retained persistently until deleted or cleared immediately on the Profile / Me page',
    },
    {
      scene: 'Visual Search',
      fields: 'Reference product image submitted by the visitor',
      sensitive: 'No',
      purpose: 'Match similar products for the current search request',
      retention: 'Cleared upon completion of matching',
    },
    orderItem,
    {
      scene: 'Merchant Admin Login Session',
      fields: 'Login email or mobile phone number, login password, and session status',
      sensitive: 'Yes',
      purpose: 'Backend authentication and access control',
      retention: 'Merchant data is retained persistently',
    },
    {
      scene: 'Arrival Alerts & Anonymous Stats',
      fields: 'Browser notification subscription identifier, language preference, and non-identifying product view counts',
      sensitive: 'No',
      purpose: 'Deliver subscribed alerts in the selected language and measure public product popularity',
      retention: 'Alerts stop immediately upon unsubscribe or identity deletion',
    },
  ];
}

const ZH_TERMS_SHARED_SECTIONS = {
  scopeOperator:
    '1. 运营主体：本站点为【站点运营主体名称】运营的网站，后台管理入口面向商家管理账号开放。',
  account: {
    id: 'account',
    heading: '三、个人资料与商家管理账号',
    paragraphs: [
      '1. 个人资料与名片：询价与订单中填写的联系方式须准确可用；访客应对自行填写的个人资料及社媒名片内容合法性负责。',
      '2. 商家管理账号：商家管理账号须妥善保管环境变量凭证及登录状态，不得转借或共享管理权限。',
    ],
  },
  ip: {
    id: 'ip',
    heading: '六、知识产权与开源组件',
    paragraphs: [
      '1. 本站点页面设计、商标标识及自研代码知识产权归属于【站点运营主体名称】或其授权方；站点集成或随客户端分发的第三方开源软件组件分别适用其各自的开源许可协议，本条款不限制用户在对应开源协议下依法享有的权利，且随构建产物保留必要的版权与许可声明。',
      '2. 用户提交的评论及询价内容，其权利归原提交方所有；提交即授予本站点在运营、展示与回复所需范围内的非独占、免版税使用许可。',
    ],
  },
  conduct: {
    id: 'conduct',
    heading: '四、使用规范与秩序维护',
    paragraphs: [
      '1. 合规使用：访客及用户使用本站点服务须遵守适用法律法规、公共秩序及本条款约定，尊重他人合法权益，并对其在本站点实施的操作及提交内容承担法律责任。',
      '2. 秩序与风控处置：对于违反适用法律法规、背离诚实信用原则、损害本站点或第三方合法权益，或影响本站点安全运行与正常使用秩序的行为，本站点有权基于运营管理、合规或风控判断采取限制访问、取消异常订单、移除内容或停止服务等措施。',
    ],
  },
  pricingDisplay:
    '1. 价格展示：页面展示的商品单价、规格阶梯价、私密报价及单码优惠券以最终确认的订单或交易条件为准。',
  serviceTermination:
    '1. 服务变更与终止：本站点可根据系统维护、业务调整或合规需要调整、暂停或终止相关服务，相关变更自页面公布后生效；访客可停止使用服务或清除个人资料。',
  termsUpdate:
    '1. 条款更新：本站点可根据业务调整修订本条款并更新生效日期，修订内容自公布之日起生效。',
} as const;

const EN_TERMS_SHARED_SECTIONS = {
  scopeOperator:
    '1. Standalone Storefront: Operated as an independent storefront by [Site Operator Legal Name]; backend management serves merchant admin accounts.',
  account: {
    id: 'account',
    heading: '3. Personal Profiles and Merchant Admin Accounts',
    paragraphs: [
      '1. Personal Profiles & Cards: Inquiry and order contacts must be accurate; visitors are responsible for submitted profile or social card content.',
      '2. Merchant Admin Accounts: Merchant admin accounts must safeguard environment credentials and login sessions without lending or sharing admin permissions.',
    ],
  },
  ip: {
    id: 'ip',
    heading: '6. Intellectual Property and Open-Source Software',
    paragraphs: [
      '1. Site designs, trademarks, and proprietary code belong to [Site Operator Legal Name] or its licensors; third-party open-source software components integrated into the Site or distributed with client builds remain governed by their respective open-source licenses (such as MIT, Apache-2.0, ISC, and BSD), with required copyright and license notices preserved in distributed assets and without restricting any rights granted under those licenses.',
      '2. Contributors retain ownership of submitted comments and inquiries, granting the Site a royalty-free, non-exclusive license for operation, display, and response.',
    ],
  },
  conduct: {
    id: 'conduct',
    heading: '4. Acceptable Use and Order Maintenance',
    paragraphs: [
      '1. Lawful Use: Visitors and users must comply with applicable laws, public order, and these Terms, respect third-party rights, and remain legally responsible for their actions and submitted content on the Site.',
      '2. Risk & Enforcement Discretion: Where conduct violates applicable law, harms the rights of the Site or others, or impairs site security or normal operations, the Site reserves the right, based on operational, compliance, or risk assessments, to restrict access, cancel irregular orders, remove content, or suspend services.',
    ],
  },
  pricingDisplay:
    '1. Pricing Display: Prices, variants, tiers, private-share prices, and single-code coupons shown on the page are subject to confirmed order or transaction terms.',
  serviceTermination:
    '1. Service Changes & Termination: The Site may modify, suspend, or terminate services for maintenance, business, or regulatory reasons upon site notice; visitors may stop using the Site or clear their profiles.',
  termsUpdate:
    '1. Updates: These Terms may be revised according to business adjustments with an updated effective date, taking effect upon publication.',
} as const;

export function getLegalEditionLabels(locale: Locale): {
  switcherLabel: string;
  global: string;
  cn: string;
} {
  return locale === 'zh-CN'
    ? {
        switcherLabel: '适用版本',
        global: '国际版',
        cn: '国内版',
      }
    : {
        switcherLabel: 'Edition',
        global: 'International',
        cn: 'China',
      };
}

const PRIVACY_CN_ZH: LegalDocument = {
  title: '隐私政策',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_ZH,
  updatedLabel: LEGAL_UPDATED_LABEL_ZH,
  intro:
    '本《隐私政策》由【站点运营主体名称】（以下称“本站点”）发布，适用于本站点提供的商品相册与店铺网站服务。本站点不提供在线收款与资金结算服务，并依据《中华人民共和国个人信息保护法》及 GB/T 35273-2020 规定处理个人信息。',
  sections: [
    {
      id: 'collection',
      heading: '一、个人信息的收集、使用与合法性基础',
      paragraphs: [
        '1. 业务功能区分：浏览公开相册、商品目录及关键词搜款属于基本浏览功能；以图搜款、点赞收藏与评论、短链分享与相册转存、个人资料与社媒名片、私密相册访问、上新通知订阅、商品询价与意向订单及商家管理登录属于扩展或管理功能，未选择扩展功能时仍可正常浏览公开商品。',
        '2. 主动提供与自动收集的信息：提交商品询价、意向订单、发表评论、完善个人资料与社媒名片或登录商家管理后台时，本站点收集相应提交的称呼、联系方式、订单备注、账号凭据或名片信息；同时记录必要浏览标识、点赞收藏与转存状态、安全日志。在获得同意后记录公开商品汇总浏览统计数据，不存储真实 IP 地址，不采集设备指纹。',
        '3. 设备权限调用：使用以图搜款或上传商品图文功能时，按操作请求调用相机或本地相册读取权限，拒绝授权对应影响上传或以图搜款功能。',
        '4. 敏感信息与授权例外：依据 GB/T 35273-2020，本站点涉及的个人敏感信息包括手机号码、商品订单及状态记录、商家管理账号登录密码，在依法取得相应同意或具备法定基础后处理（不收集银行卡号、支付密码或资金账户凭证）。依据《中华人民共和国个人信息保护法》第十三条及 GB/T 35273-2020 第 5.6 条，为订立履行合同、履行法定义务、紧急情况下保护生命财产安全或合理处理合法公开信息所必需时，依法免于事先取得同意。',
      ],
    },
    ZH_PRIVACY_SHARED_SECTIONS.checklist,
    ZH_PRIVACY_SHARED_SECTIONS.cookies,
    {
      id: 'sharing',
      heading: '四、委托处理、信息转移与第三方外部链接',
      paragraphs: [
        '1. 站内与委托处理：询价、意向订单与评论由本站点运营方处理，不出售个人信息；基础设施与云存储等服务由受托服务商提供，并受相应服务协议及安全规范约束。站点前端所用的开源基础组件仅在访客浏览器本地运行，不向第三方采集或回传个人信息。详见《第三方共享与处理者清单》。',
        '2. 第三方外部链接：页面公示的外部联系方式或商家配置的外部 HTTPS 跳转链接由外部服务方独立运营，访客跳转至外部站点沟通或完成付款时适用该第三方自身的隐私政策与服务条款，本站点不获取其支付凭据，亦不对外部网站的内容、隐私保护及资金交易承担控制或担保责任。',
        '3. 信息转移与法定情形：因合并、分立、解散或资产重组情形涉及个人信息转移的，按适用法律法规处理；本站点亦可能依据适用法律法规或有权机关要求提供相关记录。',
      ],
    },
    {
      id: 'storage',
      heading: '五、数据存储与安全保护',
      paragraphs: [
        '1. 存储地点与期限：本站点境内业务运营产生的信息存储于中华人民共和国境内服务器。除当次以图搜款临时匹配数据及访客主动即时注销清理的个人身份外，用户业务数据与商家数据持续保留，不存在基于未登录或未活跃天数的自动清退或冻结机制。',
        '2. 安全保护措施：采取加密传输、密码加密存储、多端会话控制、分级权限管理及上传文件校验等安全措施，用于降低未经授权访问、泄露或篡改的风险。网络传输与信息存储存在固有安全风险。',
      ],
    },
    {
      id: 'rights',
      heading: '六、个人信息主体权利与账号注销',
      paragraphs: [
        '1. 查阅、更正、删除与即时注销：访客可通过「个人中心」查阅、修改个人资料、在「个性化设置」中配置本地缓存偏好（语言、外观模式、主题色、海报与店铺二维码模板、上新通知订阅）、导出数据或管理隐私偏好；点击「注销站内身份」立即删除站内身份并清除站点 Cookie 与浏览器本地缓存。商家管理账号可在管理端「管理中心」中配置通用个性化设置及导出店铺相关数据。',
        '2. 自动化决策说明：本站点不实施基于用户画像的差异化定价；检索与私密报价按公开属性、图像相似度及预设规则生成。',
      ],
    },
    {
      id: 'minors',
      heading: '七、未成年人保护',
      paragraphs: [
        '1. 本站点不面向未满十八周岁的未成年人提供商业订单或商家管理服务，且不收集十四周岁以下儿童个人信息；十四至十八周岁未成年人应在监护人指导下使用。',
        '2. 监护人发现未经同意提供未成年人个人信息的，可通过第九章联系方式联系本站点处理。',
      ],
    },
    ZH_PRIVACY_SHARED_SECTIONS.updates,
    ZH_PRIVACY_SHARED_SECTIONS.contact,
  ],
  checklists: {
    mainTabLabel: '隐私政策正文',
    collectedTabLabel: '已收集个人信息清单',
    collectedIntro: '以下列明本站点各业务场景收集个人信息的情况。',
    collectedColumns: ZH_COLLECTED_COLUMNS,
    collectedItems: buildZhCollectedItems({
      scene: '商品询价与意向订单登记',
      fields: '联系人称呼、联系渠道、备注、商品订单及状态记录',
      sensitive: '是',
      purpose: '报价沟通、库存核对、订单状态记录及安排履约售后',
      retention: '在实现业务目的所需期限或适用法规要求期限内保存',
    }),
    thirdPartyTabLabel: '第三方共享与处理者清单',
    thirdPartyIntro: '以下列明本站点接入的受托服务商与合作方信息。',
    sdkDeclarationTitle: '第三方服务与客户端组件说明',
    sdkDeclarationBody:
      '本站点前端界面所集成的开源基础组件随页面资源在访客浏览器本地运行，不作为第三方统计或广告 SDK 向外回传个人数据；基于站点托管、安全防护与媒体分发实际接入的受托服务商如下表所列，页面公示的外部联系方式或第三方跳转链接属于站外服务。',
    thirdPartyColumns: ZH_THIRD_PARTY_COLUMNS,
    thirdPartyItems: [
      {
        recipient: '基础设施、边缘安全与云存储服务商',
        purpose: '提供站点托管、安全防护及商品图文视频存储分发',
        fields: '商品媒体文件及必要访问安全日志',
        method: '加密传输、服务安全协议与境内存储',
        policyUrl: '【基础设施或云存储服务商名称及官方隐私政策链接】',
      },
    ],
  },
};

const PRIVACY_CN_EN: LegalDocument = {
  title: 'Privacy Policy',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_EN,
  updatedLabel: LEGAL_UPDATED_LABEL_EN,
  intro:
    'This Privacy Policy is issued by [Site Operator Legal Name] (“the Site”) and applies to its standalone product catalog and album website services. The Site provides no online payment or settlement service and processes personal information under PRC laws and GB/T 35273-2020.',
  sections: [
    {
      id: 'collection',
      heading: '1. Collection, Use and Legal Bases of Personal Information',
      paragraphs: [
        '1. Function Scope: Browsing public albums, catalog media, and keyword search constitute basic browsing functions. Visual search, likes, favorites, comments, short-link sharing, saved albums, personal profiles and social cards, private albums, arrival alerts, inquiries, order intents, and merchant admin login serve as extended or management functions; public browsing remains available if extended features are not used.',
        '2. Voluntarily Provided & Automatically Collected Information: When submitting inquiries, order intents, or comments, updating personal profiles and social cards, or signing in to a merchant admin account, the Site collects the submitted contact name, contact details, order remarks, account credentials, or card information, alongside essential browsing identifiers, likes/favorites/saved album state, and security logs. Aggregate public product view statistics are recorded upon consent without storing raw IP addresses or collecting device fingerprints.',
        '3. Device Permissions: Camera or local photo library access may be requested when using visual search or catalog media uploads; declining affects those features.',
        '4. Sensitive Data & Statutory Exceptions: Under GB/T 35273-2020, Sensitive Personal Information covers mobile phone numbers, order and status records, and merchant admin passwords, processed upon applicable consent or statutory basis (bank card numbers, payment PINs, and financial account credentials are not collected or stored). Under PIPL Article 13 and GB/T 35273-2020 Section 5.6, prior consent is exempted where necessary for contract performance, statutory duties, emergencies, or reasonable processing of lawfully public data.',
      ],
    },
    EN_PRIVACY_SHARED_SECTIONS.checklist,
    EN_PRIVACY_SHARED_SECTIONS.cookies,
    {
      id: 'sharing',
      heading: '4. Entrusted Processing, Transfers & External Links',
      paragraphs: [
        '1. Processing & Entrusted Providers: Inquiries, order intents, and comments are handled by the operator and are not sold to third parties. Infrastructure and cloud storage services are provided under applicable service terms and security controls. Bundled client-side open-source UI libraries execute locally without transmitting personal information to third parties. See the Third-Party & Sub-processor Checklist.',
        '2. Third-Party External Links: External contact channels and merchant-configured external HTTPS links are operated independently by third parties; where visitors follow such links to communicate or complete off-site payment, the third party’s own privacy policy and terms apply, and the Site receives no payment credentials and exercises no control over external sites.',
        '3. Transfers & Legal Requests: Transfers of personal information in connection with a merger, division, dissolution, or reorganization are handled under applicable law. Records may also be provided where required by applicable law or competent authorities.',
      ],
    },
    {
      id: 'storage',
      heading: '5. Storage Location, Retention & Security Safeguards',
      paragraphs: [
        '1. Storage Location & Retention: Operational data for domestic services is stored within the People’s Republic of China. Except for transient visual-search matching and visitor identities immediately deleted by the user, user business data and merchant data are retained persistently without automatic inactivity purge or freeze.',
        '2. Security Safeguards: Uses encrypted transmission, encrypted password storage, multi-device session control, role-based access control, and upload checks to mitigate unauthorized access, disclosure, or tampering risks. Network transmission and system storage carry inherent security risks.',
      ],
    },
    {
      id: 'rights',
      heading: '6. Data Subject Rights and Account Closure',
      paragraphs: [
        '1. Access, Rectification, Deletion & Instant Identity Removal: Visitors may view or edit profiles, configure local-cached personalization preferences (language, appearance mode, theme colors, poster and store QR templates, and arrival alert subscriptions), export data, or manage privacy settings on the Profile / Me page; clicking Delete Identity immediately removes the in-site identity and clears site cookies and browser local caches. Merchant admin accounts may configure shared personalization preferences and export store data in the merchant admin console.',
        '2. Automated Decision-Making: The Site performs no profiling-based discriminatory pricing; search results and private pricing follow public attributes, image similarity, and preset rules.',
      ],
    },
    {
      id: 'minors',
      heading: '7. Protection of Minors',
      paragraphs: [
        '1. The Site does not provide commercial order or merchant admin services to minors under 18 and does not knowingly collect data from children under 14; minors aged 14–18 must act under guardian guidance.',
        '2. Guardians may contact Section 9 regarding unauthorized minor data.',
      ],
    },
    EN_PRIVACY_SHARED_SECTIONS.updates,
    EN_PRIVACY_SHARED_SECTIONS.contact,
  ],
  checklists: {
    mainTabLabel: 'Privacy Policy',
    collectedTabLabel: 'Collected Info Checklist',
    collectedIntro:
      'Personal information collected across Site business scenarios is listed below.',
    collectedColumns: EN_COLLECTED_COLUMNS,
    collectedItems: buildEnCollectedItems({
      scene: 'Inquiries & Order Intent Recording',
      fields: 'Contact name, contact channel, notes, order and status records',
      sensitive: 'Yes (phone number & order records)',
      purpose: 'Quotation, order status recording, and fulfillment',
      retention: 'Retained as necessary for business purposes or under applicable law',
    }),
    thirdPartyTabLabel: 'Third-Party & Sub-processor Checklist',
    thirdPartyIntro:
      'Entrusted service providers integrated with the Site are listed below.',
    sdkDeclarationTitle: 'Third-Party Service & Client Library Notice',
    sdkDeclarationBody:
      'Open-source client libraries integrated into the storefront execute locally within the visitor’s browser and do not transmit personal information to third-party tracking or advertising SDK endpoints; entrusted service providers integrated for site hosting, security protection, and media delivery are listed below, while external contact channels or redirect links operate separately off-site.',
    thirdPartyColumns: EN_THIRD_PARTY_COLUMNS,
    thirdPartyItems: [
      {
        recipient: 'Infrastructure, Edge Security & Cloud Storage Provider',
        purpose: 'Host Site services, provide security protection, and deliver catalog media',
        fields: 'Catalog media assets and essential security logs',
        method: 'Encrypted transmission, service security terms, and domestic storage',
        policyUrl: '[Infrastructure or Cloud Storage Provider Name & Privacy Policy URL]',
      },
    ],
  },
};

const PRIVACY_GLOBAL_ZH: LegalDocument = {
  title: '隐私政策',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_ZH,
  updatedLabel: LEGAL_UPDATED_LABEL_ZH,
  intro:
    '本《隐私政策》由【站点运营主体名称】（以下称“本站点”）发布，适用于本站点提供的商品相册与店铺网站服务。',
  sections: [
    {
      id: 'collection',
      heading: '一、个人信息的收集、使用与合法性基础',
      paragraphs: [
        '1. 业务功能区分：浏览公开相册、商品目录及关键词搜款属于基本浏览功能；以图搜款、点赞收藏与评论、短链分享与相册转存、个人资料与社媒名片、私密相册访问、上新通知订阅、商品询价与订单（含跳转 Stripe 结账、校验外链付款入口及查看订单付款状态）及商家管理登录属于扩展或管理功能，未选择扩展功能时仍可正常浏览公开商品。',
        '2. 主动提供与自动收集的信息：提交商品询价、订单、发表评论、完善个人资料与社媒名片或登录商家管理后台时，本站点收集相应提交的称呼、联系方式、订单备注、账号凭据或名片信息；同时记录必要浏览标识、点赞收藏与转存状态、安全日志。在明确同意后记录汇总统计数据，不存储真实 IP 地址，不采集设备指纹。',
        '3. 设备权限调用：使用以图搜款或上传商品图文功能时，按操作请求调用相机或本地相册读取权限，拒绝授权对应影响上传或以图搜款功能。',
        '4. 合法性基础与敏感信息边界：依据履行合同（目录展示、检索、以图搜款、询价订单、发起 Stripe 结账与状态同步）、合法利益及必要运行（防范异常访问与欺诈、保存基础偏好）、明确同意（统计与通知）及法定义务（税务、会计及监管记录）处理个人数据。本站点不收集适用法规定义的特殊类别敏感数据，亦不保存银行卡号或安全码。',
      ],
    },
    ZH_PRIVACY_SHARED_SECTIONS.checklist,
    ZH_PRIVACY_SHARED_SECTIONS.cookies,
    {
      id: 'sharing',
      heading: '四、信息共享、信息转移与第三方外部链接',
      paragraphs: [
        '1. 站内与受托处理：询价、订单与评论由本站点运营方处理，不出售个人信息；依据业务及安全合规需要，在线支付经由第三方支付服务商 Stripe 承载（结账时传输订单编号、应付金额与币种，银行卡信息、资金结算与支付保障均由 Stripe 依据其官方规则处理与提供），并与基础设施、边缘安全与对象存储服务商（依据相应服务协议及数据处理条款）合作。站点前端所用的开源基础组件仅在访客浏览器本地运行，不向第三方采集或回传个人数据。详见《第三方共享与处理者清单》。',
        '2. 第三方外部链接：页面公示的外部联系方式或商家配置的外部 HTTPS 跳转链接由外部服务方独立运营，访客跳转至外部站点沟通或完成付款时适用该第三方自身的隐私政策与服务条款，本站点不获取其支付凭据，亦不对外部网站的内容、隐私保护及资金交易承担控制或担保责任。',
        '3. 信息转移与法定情形：因合并、分立、解散或资产重组情形涉及个人信息转移的，按适用法律法规处理；本站点亦可能依据适用法律法规或有权机关要求提供相关记录。',
      ],
    },
    {
      id: 'storage',
      heading: '五、数据存储、跨境传输与安全保护',
      paragraphs: [
        '1. 存储期限与跨境传输：除当次以图搜款临时匹配数据及访客主动即时注销清理的个人身份外，订单、收款记录、聚合统计与商家数据均持续保留，不存在基于未登录或未活跃天数的自动清退或冻结机制。涉及从欧洲经济区、英国或瑞士向境外传输个人数据时，依据标准合同条款或等效保障机制保护。',
        '2. 安全保护措施：采取加密传输、密码加密存储、多端会话控制、分级权限管理及上传文件校验等安全措施，用于降低未经授权访问、泄露或篡改的风险。网络传输与信息存储存在固有安全风险。',
      ],
    },
    {
      id: 'rights',
      heading: '六、个人信息主体权利、地区声明与账号注销',
      paragraphs: [
        '1. 权利行使与即时注销：访客可通过「个人中心」查阅、修改个人资料、在「个性化设置」中配置本地缓存偏好（语言、外观模式、主题色、海报与店铺二维码模板、上新通知订阅）、导出数据或管理隐私偏好；点击「注销站内身份」立即删除站内身份、清除站点 Cookie 与浏览器本地缓存。商家管理账号可在管理端「管理中心」中配置通用个性化设置。适用法域的数据主体亦可通过第九章联系方式行使依法享有的访问、更正、删除、限制、可携、反对或撤回同意权利。',
        '2. 自动化决策与广告共享说明：本站点不实施基于用户画像的差异化定价或自动化决断（商品检索与报价按公开属性及预设规则生成），亦不出售个人信息，不共享个人信息用于跨上下文行为广告。',
      ],
    },
    {
      id: 'minors',
      heading: '七、未成年人保护',
      paragraphs: [
        '1. 本站点不面向未满十三周岁或适用法域法定数字同意年龄的儿童提供商业订单或商家管理服务，且不收集该年龄段儿童个人数据。',
        '2. 监护人发现未经同意提供未成年人个人信息的，可通过第九章联系方式联系本站点处理。',
      ],
    },
    ZH_PRIVACY_SHARED_SECTIONS.updates,
    ZH_PRIVACY_SHARED_SECTIONS.contact,
  ],
  checklists: {
    mainTabLabel: '隐私政策正文',
    collectedTabLabel: '已收集个人信息清单',
    collectedIntro: '以下列明本站点各业务场景收集个人信息的情况。',
    collectedColumns: ZH_COLLECTED_COLUMNS,
    collectedItems: buildZhCollectedItems({
      scene: '商品询价、订单与支付状态记录',
      fields: '联系人称呼、联系渠道、备注、商品订单及状态记录',
      sensitive: '是',
      purpose: '报价沟通、订单确认、同步 Stripe 回传的支付状态及履约售后',
      retention: '在实现业务目的所需期限或适用税务与会计法规要求期限内保存',
    }),
    thirdPartyTabLabel: '第三方共享与处理者清单',
    thirdPartyIntro: '以下列明本站点接入的第三方服务商与受托处理方信息。',
    sdkDeclarationTitle: '第三方服务与客户端组件说明',
    sdkDeclarationBody:
      '本站点不做第三方统计或广告 SDK ；基于站点运行及第三方在线结账实际接入的数据服务商与受托处理方见下表，页面公示的外部联系方式或第三方跳转链接属于站外服务。',
    thirdPartyColumns: ZH_THIRD_PARTY_COLUMNS,
    thirdPartyItems: [
      {
        recipient: '基础设施、边缘安全与对象存储服务商',
        purpose: '提供站点托管、安全防护及商品媒体分发',
        fields: '商品媒体文件及必要访问安全日志',
        method: '加密传输、数据处理条款与标准合同条款',
        policyUrl: '【基础设施/云存储服务商名称及官方隐私政策链接】',
      },
      {
        recipient: 'Stripe',
        purpose: '提供第三方在线托管结账及回传订单支付状态',
        fields: '订单编号、应付金额与币种（银行卡信息与资金流转由 Stripe 处理）',
        method: '加密传输与 Stripe 官方规则保障',
        policyUrl: 'https://stripe.com/privacy',
      },
    ],
  },
};

const PRIVACY_GLOBAL_EN: LegalDocument = {
  title: 'Privacy Policy',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_EN,
  updatedLabel: LEGAL_UPDATED_LABEL_EN,
  intro:
    'This Privacy Policy is issued by [Site Operator Legal Name] (“the Site”) and governs its standalone product catalog and album website services.',
  sections: [
    {
      id: 'collection',
      heading: '1. Collection, Use and Legal Bases of Personal Information',
      paragraphs: [
        '1. Function Scope: Browsing public albums, catalog media, and keyword search constitute basic browsing functions. Visual search, likes, favorites, comments, short-link sharing, saved albums, personal profiles and social cards, private albums, arrival alerts, inquiries, orders (including Stripe checkout redirect, verified external payment links, and order payment status), and merchant admin login serve as extended or management functions; public browsing remains available if extended features are not used.',
        '2. Voluntarily Provided & Automatically Collected Information: When submitting inquiries, orders, or comments, updating personal profiles and social cards, or signing in to a merchant admin account, the Site collects the submitted contact name, contact details, order remarks, account credentials, or card information, alongside essential browsing identifiers, likes/favorites/saved album state, and security logs. Aggregate statistics are recorded upon explicit consent without storing raw IP addresses or collecting device fingerprints.',
        '3. Device Permissions: Camera or local photo library access may be requested when using visual search or catalog media uploads; declining affects those features.',
        '4. Legal Bases & Sensitive Data Boundaries: Processing relies on Contract Performance (displaying catalogs, search and visual search, processing inquiries and orders, initiating Stripe checkout and syncing payment status), Legitimate Interests & Essential Operation (mitigating abuse/fraud and preserving basic preferences), Explicit Consent (analytics and arrival alerts), and Legal Obligations (tax, accounting, and regulatory records). No GDPR Article 9 special category data, bank card numbers, or CVV codes are collected or stored.',
      ],
    },
    EN_PRIVACY_SHARED_SECTIONS.checklist,
    EN_PRIVACY_SHARED_SECTIONS.cookies,
    {
      id: 'sharing',
      heading: '4. Data Sharing, Transfers & External Links',
      paragraphs: [
        '1. Processing & Sub-processors: Inquiries, orders, and comments are handled by the operator and are not sold to third parties. For business and security needs, online payment is carried by the third-party provider Stripe (transmitting order reference, amount, and currency, while card details, settlement, and payment protection are handled by Stripe under Stripe’s own terms), alongside infrastructure, edge security, and object storage providers under DPAs. Bundled client-side open-source UI libraries execute locally without collecting or transmitting personal data to third parties. See the Third-Party & Sub-processor Checklist.',
        '2. Third-Party External Links: External contact channels and merchant-configured external HTTPS links are operated independently by third parties; where visitors follow such links to communicate or complete off-site payment, the third party’s own privacy policy and terms apply, and the Site receives no payment credentials and exercises no control over external sites.',
        '3. Transfers & Legal Requests: Transfers of personal data in connection with a merger, division, dissolution, or reorganization are handled under applicable law. Records may also be provided where required by applicable law or competent authorities.',
      ],
    },
    {
      id: 'storage',
      heading: '5. Storage, Transfers & Security Safeguards',
      paragraphs: [
        '1. Retention & International Transfers: Except for transient visual-search matching and visitor identities immediately deleted by the user, granular anonymous analytics events are purged according to the store-configured retention schedule, and soft-deleted comments or recycle-bin items are held temporarily until restored or permanently purged; order records, aggregate analytics, and single-store merchant data are retained persistently without automatic inactivity purge or freeze. Cross-border transfers from the EEA, UK, or Switzerland are safeguarded by Standard Contractual Clauses (SCCs) or equivalent mechanisms.',
        '2. Security Safeguards: Uses encrypted transmission, encrypted password storage, multi-device session control, role-based access control, and upload checks to mitigate unauthorized access, disclosure, or tampering risks. Network transmission and system storage carry inherent security risks.',
      ],
    },
    {
      id: 'rights',
      heading: '6. Privacy Rights, Regional Notices & Account Closure',
      paragraphs: [
        '1. Exercising Rights & Instant Identity Removal: Visitors may view or edit profiles, configure local-cached personalization preferences (language, appearance mode, theme colors, poster and store QR templates, and arrival alert subscriptions), export data, or manage privacy settings on the Profile / Me page; clicking Delete Identity immediately removes the in-site identity and clears site cookies and browser local caches. Merchant admin accounts may configure shared personalization preferences in the merchant admin console. Data subjects in protected jurisdictions may also contact Section 9 to exercise statutory rights to access, rectify, erase, restrict, port, object, or withdraw consent.',
        '2. Automated Decision-Making & Ad Sharing: The Site performs no profiling-based discriminatory pricing or automated decision-making (search and pricing follow public attributes and preset rules), does not sell personal information, and does not share personal information for cross-context behavioral advertising.',
      ],
    },
    {
      id: 'minors',
      heading: '7. Protection of Minors',
      paragraphs: [
        '1. The Site does not provide commercial order or merchant admin services to children under 13 or the applicable digital age of consent, and does not knowingly collect personal data from such minors.',
        '2. Guardians may contact Section 9 regarding unauthorized minor data.',
      ],
    },
    EN_PRIVACY_SHARED_SECTIONS.updates,
    EN_PRIVACY_SHARED_SECTIONS.contact,
  ],
  checklists: {
    mainTabLabel: 'Privacy Policy',
    collectedTabLabel: 'Collected Info Checklist',
    collectedIntro:
      'Personal data processed across Site business scenarios is listed below.',
    collectedColumns: EN_COLLECTED_COLUMNS,
    collectedItems: buildEnCollectedItems({
      scene: 'Inquiries, Orders & Stripe Status Records',
      fields: 'Contact name, contact channel, notes, order and payment status records',
      sensitive: 'Yes (contact info & order records)',
      purpose: 'Quotation, order confirmation, Stripe payment status updates, and fulfillment',
      retention: 'Retained as necessary for business purposes or under applicable tax and accounting law',
    }),
    thirdPartyTabLabel: 'Third-Party & Sub-processor Checklist',
    thirdPartyIntro:
      'Third-party service providers and sub-processors integrated with the Site are listed below.',
    sdkDeclarationTitle: 'Third-Party Service & Client Library Notice',
    sdkDeclarationBody:
      'The Site uses no third-party analytics or advertising SDKs; service providers and sub-processors integrated for site operations and third-party online checkout are listed below, while external contact channels or redirect links operate separately off-site.',
    thirdPartyColumns: EN_THIRD_PARTY_COLUMNS,
    thirdPartyItems: [
      {
        recipient: 'Infrastructure, Edge Security & Object Storage Provider',
        purpose: 'Host Site services, provide security protection, and deliver catalog media',
        fields: 'Catalog media assets and essential security logs',
        method: 'Encrypted transport, DPA, and Standard Contractual Clauses (SCCs)',
        policyUrl: '[Infrastructure / Storage Provider Name & Privacy Policy URL]',
      },
      {
        recipient: 'Stripe',
        purpose: 'Provide third-party hosted online checkout and return order payment status',
        fields: 'Order reference, payable amount, and currency (card details and funds handled by Stripe)',
        method: 'Encrypted transmission under Stripe’s own terms and safeguards',
        policyUrl: 'https://stripe.com/privacy',
      },
    ],
  },
};

const TERMS_CN_ZH: LegalDocument = {
  title: '服务条款',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_ZH,
  updatedLabel: LEGAL_UPDATED_LABEL_ZH,
  intro:
    '本《服务条款》（以下称“本条款”）由访问或使用本站点服务的用户与【站点运营主体名称】（以下称“本站点”）共同缔结。浏览、发表评论、使用个人名片与相册功能、提交询价或意向订单，或使用商家管理账号登录本站点，即视为接受本条款。',
  sections: [
    {
      id: 'scope',
      heading: '一、协议范围与主体说明',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.scopeOperator,
        '2. 规则与适用年龄：本站点公布的《隐私政策》、商品说明及页面公告构成本条款组成部分。未满十八周岁未成年人须在监护人指导下使用本站点服务。',
      ],
    },
    {
      id: 'service',
      heading: '二、服务内容与使用许可',
      paragraphs: [
        '1. 服务内容与使用许可：在遵守本条款的前提下，授予非独占、不可转让的访问权限，用于浏览公开相册与商品目录、关键词与以图搜款、点赞收藏与评论、短链分享与相册转存、个人资料与社媒名片、私密相册访问、上新通知订阅、商品询价及意向订单登记。',
        '2. 服务定位与功能页清单：商品展示、询价沟通与意向订单登记服务；功能清单：商品搜款、店铺动态、我的相册、个人中心、商品详情、订单支付及法律说明。',
      ],
    },
    ZH_TERMS_SHARED_SECTIONS.account,
    ZH_TERMS_SHARED_SECTIONS.conduct,
    {
      id: 'orders',
      heading: '五、价格展示与站外交易说明',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.pricingDisplay,
        '2. 意向登记与站外付款：询价与意向订单用于登记选品意向，不触发自动扣款，亦不构成发货确认；实际付款通过页面公示的外部联系方式或第三方跳转链接于站外完成。',
        '3. 外部链接责任声明：本站点对外部第三方跳转链接及站外平台无控制权，外部页面不受本条款约束；站外交易的沟通、付款、履约与售后由实际交易方与对应外部平台依据另行约定及适用法律处理，本站点不对外部平台服务或站外交易承担责任。',
      ],
    },
    ZH_TERMS_SHARED_SECTIONS.ip,
    {
      id: 'termination',
      heading: '七、服务变更、免责与责任限制',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.serviceTermination,
        '2. 免责与责任限制：本站点按“现状”及“可用状态”提供服务，不就服务连续可用性、内容准确性或特定结果作出明示或默示保证；在法律允许范围内，本站点不对不可抗力、基础网络故障、外部平台或用户终端导致的间接损失或利润损失承担赔偿责任（法律禁止排除的责任除外）。',
      ],
    },
    {
      id: 'about',
      heading: '八、条款更新、适用法律与联系',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.termsUpdate,
        '2. 适用法律与联系：适用中华人民共和国法律，争议协商不成的由运营主体所在地有管辖权人民法院管辖。疑问与申诉可通过《隐私政策》第九章联系方式提交。',
      ],
    },
  ],
};

const TERMS_CN_EN: LegalDocument = {
  title: 'Terms of Service',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_EN,
  updatedLabel: LEGAL_UPDATED_LABEL_EN,
  intro:
    'These Terms of Service (“Terms”) are entered into by users accessing or using the Site and [Site Operator Legal Name] (“the Site”). Browsing, posting comments, using personal cards or saved albums, submitting inquiries or order intents, or signing in with a merchant admin account constitutes acceptance.',
  sections: [
    {
      id: 'scope',
      heading: '1. Scope and Operator Identity',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.scopeOperator,
        '2. Rules & Age Requirements: The Privacy Policy, product notices, and site announcements form part of these Terms. Minors under 18 require guardian guidance when using Site services.',
      ],
    },
    {
      id: 'service',
      heading: '2. Service Scope and License',
      paragraphs: [
        '1. Features & License: Subject to these Terms, grants a non-exclusive, non-transferable right to browse public albums and catalogs, run keyword and visual search, use likes, favorites, comments, short-link sharing, saved albums, personal profiles and social cards, access private albums, subscribe to arrival alerts, and submit inquiries or order intents.',
        '2. Service Positioning & Functional Pages: Provides product display, inquiry communication, and order intent recording services. Functional pages include: Product Search, Store Feed, My Albums, Profile / Me, Product Details, Order Payment, and Legal Policies.',
      ],
    },
    EN_TERMS_SHARED_SECTIONS.account,
    EN_TERMS_SHARED_SECTIONS.conduct,
    {
      id: 'orders',
      heading: '5. Pricing Display and Off-Site Transactions',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.pricingDisplay,
        '2. Order Intent & Off-Site Payment: Inquiries and order intents record product interest and do not trigger automatic charging or confirm shipment; payment is completed off-site via published contacts or third-party redirect links.',
        '3. External Responsibility Separation: The Site has no control over external redirect platforms, which sit outside these Terms; off-site communication, payment, fulfillment, and after-sales are handled by transacting parties and external providers under separate agreement and applicable law, without Site liability.',
      ],
    },
    EN_TERMS_SHARED_SECTIONS.ip,
    {
      id: 'termination',
      heading: '7. Service Changes, Disclaimers and Liability Limits',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.serviceTermination,
        '2. Disclaimers & Liability Limits: The Site is provided on an “as is” and “as available” basis without warranties of continuous availability, accuracy, or fitness for a particular purpose. To the extent permitted by law, the Site is not liable for indirect or lost-profit damages arising from force majeure, network failures, external platforms, or user devices, except where liability cannot be excluded by law.',
      ],
    },
    {
      id: 'about',
      heading: '8. Updates, Governing Law and Contact',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.termsUpdate,
        '2. Governing Law & Contact: Governed by PRC law; unresolved disputes go to a competent People’s Court in the operator’s jurisdiction. Inquiries or appeals may use Section 9 of the Privacy Policy.',
      ],
    },
  ],
};

const TERMS_GLOBAL_ZH: LegalDocument = {
  title: '服务条款',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_ZH,
  updatedLabel: LEGAL_UPDATED_LABEL_ZH,
  intro:
    '本《服务条款》（以下称“本条款”）由访问或使用本站点服务的用户与【站点运营主体名称】（以下称“本站点”）共同缔结。浏览、发表评论、使用个人名片与相册功能、提交询价或订单，或使用商家管理账号登录本站点，即视为接受本条款。',
  sections: [
    {
      id: 'scope',
      heading: '一、协议范围与主体说明',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.scopeOperator,
        '2. 规则与适用年龄：本站点公布的《隐私政策》、商品说明及页面公告构成本条款组成部分。使用本站点服务及缔结合同须达到所在地区法定年龄，未达年龄者须经父母或法定监护人同意。',
      ],
    },
    {
      id: 'service',
      heading: '二、服务内容与使用许可',
      paragraphs: [
        '1. 服务内容与使用许可：在遵守本条款的前提下，授予非独占、不可转让的访问权限，用于浏览公开相册与商品目录、关键词与以图搜款、点赞收藏与评论、短链分享与相册转存、个人资料与社媒名片、私密相册访问、上新通知订阅、商品询价与订单（含跳转 Stripe 结账、受校验外链付款入口及查看订单付款状态）。',
        '2. 服务定位与功能页清单：商品展示、询价与订单服务，在线支付经由第三方 Stripe 承载并适用其官方规则；功能清单：商品搜款、店铺动态、我的相册、个人中心、商品详情、订单支付及法律说明。',
      ],
    },
    ZH_TERMS_SHARED_SECTIONS.account,
    ZH_TERMS_SHARED_SECTIONS.conduct,
    {
      id: 'orders',
      heading: '五、价格展示与在线支付说明',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.pricingDisplay,
        '2. 订单确认与 Stripe 在线支付：询价不构成订单；提交订单需经本站点确认。在线支付经由第三方 Stripe 托管结账页面发起；在线支付处理、资金结算及支付保障均由 Stripe 作为第三方服务方依据其官方协议与规则提供并承担，本站点不做线下付款承诺或保障。',
        '3. 履约安排与站外行为划分：配送方式、清关关税及售后安排以订单确认结果及双方另行确认为准，并遵守适用消费者保护法律；站外沟通或线下付款不受本条款约束，本站点不承担保证或中介赔偿责任。',
      ],
    },
    ZH_TERMS_SHARED_SECTIONS.ip,
    {
      id: 'termination',
      heading: '七、服务变更、免责与责任限制',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.serviceTermination,
        '2. 免责与责任限制：本站点按“现状”及“可用状态”提供服务，不就服务连续可用性、内容准确性或特定结果作出明示或默示保证；在法律允许范围内，本站点不对不可抗力、基础网络故障、第三方 Stripe 服务、用户终端或站外行为导致的间接损失或利润损失承担赔偿责任（法律禁止排除的责任除外）。',
      ],
    },
    {
      id: 'about',
      heading: '八、条款更新、适用法律与联系',
      paragraphs: [
        ZH_TERMS_SHARED_SECTIONS.termsUpdate,
        '2. 适用法律与联系：受【站点运营主体所在地法律】管辖，不妨碍受保护法域消费者适用当地不可克减的保护法及向当地法院提起诉讼。疑问与申诉可通过《隐私政策》第九章联系方式提交。',
      ],
    },
  ],
};

const TERMS_GLOBAL_EN: LegalDocument = {
  title: 'Terms of Service',
  effectiveLabel: LEGAL_EFFECTIVE_LABEL_EN,
  updatedLabel: LEGAL_UPDATED_LABEL_EN,
  intro:
    'These Terms of Service (“Terms”) are entered into by users accessing or using the Site and [Site Operator Legal Name] (“the Site”). Browsing, posting comments, using personal cards or saved albums, submitting inquiries or orders, or signing in with a merchant admin account constitutes acceptance.',
  sections: [
    {
      id: 'scope',
      heading: '1. Scope and Operator Identity',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.scopeOperator,
        '2. Rules & Age Requirements: The Privacy Policy, product notices, and site announcements form part of these Terms. Users must meet the legal minimum age to contract in their jurisdiction or obtain parent/guardian consent.',
      ],
    },
    {
      id: 'service',
      heading: '2. Service Scope and License',
      paragraphs: [
        '1. Features & License: Subject to these Terms, grants a non-exclusive, non-transferable right to browse public albums and catalogs, run keyword and visual search, use likes, favorites, comments, short-link sharing, saved albums, personal profiles and social cards, access private albums, subscribe to arrival alerts, and submit inquiries or orders (including Stripe checkout redirect, verified external payment links, and order payment status).',
        '2. Service Positioning & Functional Pages: Provides product display, inquiry, and order services, with online payment handled by Stripe under Stripe’s official rules. Functional pages include: Product Search, Store Feed, My Albums, Profile / Me, Product Details, Order Payment, and Legal Policies.',
      ],
    },
    EN_TERMS_SHARED_SECTIONS.account,
    EN_TERMS_SHARED_SECTIONS.conduct,
    {
      id: 'orders',
      heading: '5. Pricing Display and Online Checkout',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.pricingDisplay,
        '2. Order Confirmation & Stripe Payment: Inquiries are not orders; submitted orders require operator confirmation. Online payment is handled via Stripe hosted online checkout; payment processing, settlement, and payment protection are provided by Stripe under Stripe’s own terms, and the Site makes no off-site or offline payment promises or guarantees.',
        '3. Fulfillment & Off-Site Separation: Delivery, customs, duties, and returns are governed by confirmed order arrangements under applicable statutory consumer laws. Off-site communication or offline payment between parties sits outside these Terms without Site guarantee or intermediary liability.',
      ],
    },
    EN_TERMS_SHARED_SECTIONS.ip,
    {
      id: 'termination',
      heading: '7. Service Changes, Disclaimers and Liability Limits',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.serviceTermination,
        '2. Disclaimers & Liability Limits: The Site is provided on an “as is” and “as available” basis without warranties of continuous availability, accuracy, or fitness for a particular purpose. To the extent permitted by law, the Site is not liable for indirect or lost-profit damages arising from force majeure, network failures, third-party Stripe services, user devices, or off-site actions, except where liability cannot be excluded by law.',
      ],
    },
    {
      id: 'about',
      heading: '8. Updates, Governing Law and Contact',
      paragraphs: [
        EN_TERMS_SHARED_SECTIONS.termsUpdate,
        '2. Governing Law & Contact: Governed by the laws of [Operator Jurisdiction], without limiting non-waivable local consumer protections or local court rights in protected jurisdictions. Inquiries or appeals may use Section 9 of the Privacy Policy.',
      ],
    },
  ],
};

export interface LegalDocumentContext {
  storeName?: string | null;
  legalEntityName?: string | null;
  contactEmail?: string | null;
  contactAddress?: string | null;
  infraProviderName?: string | null;
  storageProviderName?: string | null;
  infraProviderPolicyUrl?: string | null;
}

function interpolateLegalText(
  text: string,
  locale: Locale,
  ctx: LegalDocumentContext,
): string {
  const isZh = locale === 'zh-CN';
  const operator =
    ctx.legalEntityName?.trim() ||
    ctx.storeName?.trim() ||
    (isZh ? '本店铺站点' : 'this Standalone Storefront');
  const email =
    ctx.contactEmail?.trim() ||
    ctx.contactAddress?.trim() ||
    (isZh ? '店铺公开联系渠道' : 'the storefront contact channel');
  const address =
    ctx.contactAddress?.trim() ||
    (isZh ? '店铺公开联系页所列地址/渠道' : 'the address/channel listed on the storefront contact page');
  const infraName = ctx.infraProviderName?.trim() || 'Cloudflare';
  const storageName = ctx.storageProviderName?.trim() || 'Cloudflare R2';
  const combinedInfra =
    infraName === storageName ? infraName : `${infraName} / ${storageName}`;
  const infraUrl =
    ctx.infraProviderPolicyUrl?.trim() ||
    (combinedInfra.toLowerCase().includes('cloudflare')
      ? 'https://www.cloudflare.com/privacypolicy/'
      : '');
  const infraProvider = infraUrl
    ? isZh
      ? `${combinedInfra}（${infraUrl}）`
      : `${combinedInfra} (${infraUrl})`
    : combinedInfra;
  const jurisdiction = isZh
    ? '站点运营主体所在地适用法律'
    : 'applicable laws of the operator jurisdiction';

  return text
    .replaceAll('【站点运营主体名称】', operator)
    .replaceAll('[Site Operator Legal Name]', operator)
    .replaceAll('【隐私保护联系邮箱】', email)
    .replaceAll('[Privacy Contact Email]', email)
    .replaceAll('【联系地址】', address)
    .replaceAll('[Mailing Address]', address)
    .replaceAll('【基础设施或云存储服务商名称及官方隐私政策链接】', infraProvider)
    .replaceAll('【基础设施/云存储服务商名称及官方隐私政策链接】', infraProvider)
    .replaceAll('[Infrastructure or Cloud Storage Provider Name & Privacy Policy URL]', infraProvider)
    .replaceAll('[Infrastructure / Storage Provider Name & Privacy Policy URL]', infraProvider)
    .replaceAll('【站点运营主体所在地法律】', jurisdiction)
    .replaceAll('[Operator Jurisdiction]', jurisdiction);
}

function mapLegalStrings<T>(value: T, mapper: (text: string) => string): T {
  if (typeof value === 'string') {
    return mapper(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => mapLegalStrings(item, mapper)) as T;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).map(([k, v]) => [
      k,
      mapLegalStrings(v, mapper),
    ]);
    return Object.fromEntries(entries) as T;
  }
  return value;
}

function resolveLegalDocument(
  doc: LegalDocument,
  locale: Locale,
  ctx: LegalDocumentContext,
): LegalDocument {
  return mapLegalStrings(doc, (text) => interpolateLegalText(text, locale, ctx));
}

export function getLegalDocument(
  kind: 'privacy' | 'terms',
  locale: Locale,
  edition: LegalEdition = locale === 'en-US' ? 'global' : 'cn',
  context: LegalDocumentContext = {},
): LegalDocument {
  let raw: LegalDocument;
  if (kind === 'privacy') {
    if (edition === 'global') {
      raw = locale === 'zh-CN' ? PRIVACY_GLOBAL_ZH : PRIVACY_GLOBAL_EN;
    } else {
      raw = locale === 'zh-CN' ? PRIVACY_CN_ZH : PRIVACY_CN_EN;
    }
  } else if (edition === 'global') {
    raw = locale === 'zh-CN' ? TERMS_GLOBAL_ZH : TERMS_GLOBAL_EN;
  } else {
    raw = locale === 'zh-CN' ? TERMS_CN_ZH : TERMS_CN_EN;
  }
  return resolveLegalDocument(raw, locale, context);
}
