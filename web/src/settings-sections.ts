/**
 * Settings' structure, as X lays out its settings: sections, some with a line
 * that says what the name alone does not, and at most one more level of
 * entries. The address names them: /settings/<section>[/<entry>].
 */
export interface SettingsEntry {
  value: string
  label: string
  hint?: string
  icon: 'globe' | 'disk' | 'queue' | 'backup' | 'devices' | 'users' | 'telegram'
}
export interface SettingsSection {
  value: string
  label: string
  hint?: string
  /** What a search finds it by besides its name and line: what it holds. */
  terms?: readonly string[]
  entries?: readonly SettingsEntry[]
  /** The admin's alone (`can.admin`): no one else has such a section. */
  admin?: boolean
}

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
  {
    value: 'shares',
    label: '公开链接',
    hint: '公开分享的收藏夹、账号和动态：链接、自定义地址与取消公开。',
    terms: ['分享', '自定义链接'],
    admin: true,
  },
  {
    value: 'admin',
    label: '管理员面板',
    admin: true,
    entries: [
      {
        value: 'users',
        label: '用户',
        hint: '邀请、撤销与备注',
        icon: 'users',
      },
      {
        value: 'origins',
        label: '域名',
        hint: '可以打开网页、用通行密钥登录的地址',
        icon: 'globe',
      },
      {
        value: 'storage',
        label: '存储用量',
        hint: '媒体、原始响应与数据库占用的空间',
        icon: 'disk',
      },
      {
        value: 'jobs',
        label: '后台任务',
        hint: '队列、暂停与限流',
        icon: 'queue',
      },
      {
        value: 'backup',
        label: '数据库备份',
        hint: 'Litestream的复制与心跳',
        icon: 'backup',
      },
      {
        value: 'telegram',
        label: 'Telegram',
        hint: '采集频道所用的应用，内联模式的存图频道',
        icon: 'telegram',
      },
    ],
  },
  { value: 'about', label: '关于', terms: ['版本', '构建时间', '源代码'] },
]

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
  }) =>
    !q ||
    [item.label, item.hint, ...(item.terms ?? [])].some((text) =>
      text?.toLowerCase().includes(q),
    )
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
