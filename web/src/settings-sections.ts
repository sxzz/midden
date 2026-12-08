/**
 * Settings' structure, as X lays out its settings: sections, some with a line
 * that says what the name alone does not, and at most one more level of
 * entries. The address names them: /settings/<section>[/<entry>]. The list
 * shows every section on its first level, in two groups: everyone's under
 * 「通用」, then the admin's under 「管理」 (there was an Admin Panel section
 * holding the admin's as entries; its addresses lead to them, router.ts).
 */
export interface SettingsEntry {
  value: string
  label: string
  hint?: string
  icon: 'devices'
}
export interface SettingsSection {
  value: string
  label: string
  hint?: string
  /** What a search finds it by besides its name and line: what it holds. */
  terms?: readonly string[]
  entries?: readonly SettingsEntry[]
  /**
   * The admin's alone (`can.admin`): no one else has such a section. They
   * form the group 「管理」.
   */
  admin?: boolean
}

/** The heading of everyone's group of sections, shown beside the admin's. */
export const GENERAL_GROUP = '通用'
/** The heading of the admin's group of sections. */
export const ADMIN_GROUP = '管理'

export const settingsSections: readonly SettingsSection[] = [
  { value: 'interface', label: '界面', terms: ['字号', '触感反馈'] },
  { value: 'account', label: '账号', terms: ['昵称'] },
  {
    value: 'login',
    label: '登录方式',
    terms: ['通行密钥', 'Telegram'],
    entries: [
      {
        value: 'sessions',
        label: '已登录的设备',
        icon: 'devices',
      },
    ],
  },
  {
    value: 'tokens',
    label: 'API令牌',
    hint: '脚本与AI代理读写收藏用的令牌。',
  },
  { value: 'about', label: '关于', terms: ['版本', '构建时间', '源代码'] },
  {
    value: 'shares',
    label: '公开链接',
    hint: '公开分享的收藏夹、账号和动态：链接、自定义地址与取消公开。',
    terms: ['分享', '自定义链接'],
    admin: true,
  },
  {
    value: 'users',
    label: '用户',
    hint: '邀请、撤销与备注',
    terms: ['邀请'],
    admin: true,
  },
  {
    value: 'origins',
    label: '域名',
    hint: '可以打开网页、用通行密钥登录的地址',
    admin: true,
  },
  {
    value: 'storage',
    label: '存储用量',
    hint: '媒体、原始响应与数据库占用的空间',
    admin: true,
  },
  {
    value: 'jobs',
    label: '后台任务',
    hint: '队列、暂停与限流',
    admin: true,
  },
  {
    value: 'backup',
    label: '数据库备份',
    hint: 'Litestream的复制与心跳',
    admin: true,
  },
  {
    value: 'telegram',
    label: 'Telegram',
    hint: '采集频道所用的应用，内联模式的存图频道，预览群组',
    terms: ['api_id', 'api_hash', '存图频道', '预览群组'],
    admin: true,
  },
]

/** The admin's sections that were entries of the Admin Panel. */
export const ADMIN_PANEL_ENTRIES = [
  'users',
  'origins',
  'storage',
  'jobs',
  'backup',
  'telegram',
] as const

export function findSection(value: string) {
  return settingsSections.find((s) => s.value === value)
}

export function findEntry(section: string, value: string) {
  return findSection(section)?.entries?.find((e) => e.value === value)
}

/**
 * The sections a user has: anyone but the admin (`admin` false) has none of the
 * admin's, and their tokens, which only read, say nothing of reading and
 * writing. Appearance holds Haptics only on a device that has it
 * (`haptics`), so only there does a search for it find Appearance.
 */
export function shownSections(
  admin: boolean,
  haptics = true,
): readonly SettingsSection[] {
  return settingsSections
    .filter((s) => admin || !s.admin)
    .map((s) =>
      s.value === 'tokens' && !admin
        ? { ...s, hint: undefined }
        : s.value === 'interface' && !haptics
          ? { ...s, terms: s.terms?.filter((t) => t !== '触感反馈') }
          : s,
    )
}

/**
 * The sections and entries a search of Settings finds, by their names and the
 * lines under them. Empty finds everything (the plain list).
 */
export function searchSettings(
  query: string,
  sections: readonly SettingsSection[] = settingsSections,
) {
  const q = query.trim().toLowerCase()
  const has = (item: {
    label: string
    hint?: string
    terms?: readonly string[]
    admin?: boolean
  }) =>
    !q ||
    [
      item.label,
      item.hint,
      ...(item.terms ?? []),
      // The group's heading finds its sections.
      item.admin ? ADMIN_GROUP : GENERAL_GROUP,
    ].some((text) => text?.toLowerCase().includes(q))
  return {
    sections: sections.filter(has),
    entries: q
      ? sections.flatMap((section) =>
          (section.entries ?? [])
            .filter(has)
            .map((entry) => ({ section, entry })),
        )
      : [],
  }
}

/** A text cut where it matches the query, for highlighting. */
export function splitMatch(text: string, query: string) {
  const q = query.trim().toLowerCase()
  const at = q ? text.toLowerCase().indexOf(q) : -1
  if (at === -1) return [{ text, hit: false }]
  return [
    { text: text.slice(0, at), hit: false },
    { text: text.slice(at, at + q.length), hit: true },
    { text: text.slice(at + q.length), hit: false },
  ].filter((part) => part.text)
}
