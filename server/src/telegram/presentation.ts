import { usernamePattern as TELEGRAM_HANDLE } from '#platforms/telegram/resolve.ts'
import { articleAssets, articleOf, articleSections } from './article.ts'
import { miniAppLink, startParam } from './links.ts'
import { sendableAssets } from './parts.ts'
import { joinSections, type Section } from './rich.ts'
import { RICH_TEXT } from './send.ts'
import type { AssetView, CollectionView, EntityView } from '#library/views.ts'
import type { InlineKeyboardButton, MessageEntity } from 'grammy/types'

export type Keyboard = InlineKeyboardButton[][]

export interface Rendered {
  text: string
  entities: MessageEntity[]
  keyboard?: Keyboard
  /**
   * The same content in parts, for a rich message; without them a rich
   * message splits `text` at its blank lines.
   */
  sections?: Section[]
}

/** A message of sections: its plain text, and the sections kept. */
export function rendered(sections: Section[], keyboard?: Keyboard): Rendered {
  return { ...joinSections(sections), keyboard, sections }
}

// --- Commands --------------------------------------------------------------

/**
 * Whom the bot answers: the admin (OWNER_TELEGRAM_ID), and a user whose
 * Telegram account is bound, in private and in groups alike
 * (docs/design/multi-user.md §10.10). Each captures as themselves. Viewing
 * and managing the library is the web app's; the bot captures, helps sign
 * in and notifies.
 */
export type BotRole = 'admin' | 'user'

export interface CommandInfo {
  name: string
  description: string
  /** Every user may use it; otherwise the admin alone. */
  users: boolean
  /** In groups too. */
  groups: boolean
  /** In groups alone (it is about the group). */
  groupsOnly?: boolean
  /**
   * In groups, its answer is for whoever asked alone (`is_ephemeral` in the
   * group's command menu); otherwise everyone there sees it.
   */
  ephemeral?: boolean
}

export const COMMANDS: CommandInfo[] = [
  { name: 'start', description: '开始使用', users: true, groups: false },
  // In groups links are only previewed; saving is the 「收藏」 button's.
  { name: 'save', description: '保存动态', users: true, groups: false },
  // A link shown without being saved (`capture/preview.ts`).
  { name: 'p', description: '预览链接（不保存）', users: true, groups: true },
  // Members' links previewed in this group (`preview-chats.ts`).
  {
    name: 'preview',
    description: '开关本群的链接预览',
    users: false,
    groups: true,
    groupsOnly: true,
    // Its answers are the admin's alone (Q21): so is their command.
    ephemeral: true,
  },
  // The site-wide totals, read-only: the same for everyone who may ask.
  { name: 'usage', description: '查看收藏库统计', users: true, groups: true },
  {
    name: 'passkey',
    description: '添加网页登录的通行密钥',
    users: true,
    groups: false,
  },
  {
    name: 'login',
    description: '在浏览器中登录',
    users: true,
    groups: false,
  },
  {
    name: 'help',
    description: '查看使用帮助',
    users: true,
    groups: true,
    ephemeral: true,
  },
]

/** The commands `role` may use in a private chat or a group. */
export function commandsFor(role: BotRole, group: boolean): CommandInfo[] {
  return COMMANDS.filter(
    (c) => (role === 'admin' || c.users) && (group ? c.groups : !c.groupsOnly),
  )
}

export function helpText(
  role: BotRole,
  group: boolean,
  /** Platforms whose links sent in private are previewed (`linkAction`). */
  previewed: { name: string; saves: boolean }[] = [],
): string {
  const lines = [
    // A forward is read in private only (`forwards.ts`); in groups links
    // are only previewed.
    group
      ? '提到 Bot 并附上支持的平台链接，或使用 /p，查看预览（不保存）；预览下的「收藏」保存到自己的收藏库。'
      : '发送支持的平台链接保存内容（每次最多 200 个），或转发频道的动态。',
  ]
  if (!group)
    for (const { name, saves } of previewed)
      lines.push(
        saves
          ? `${name} 链接默认只预览，按「收藏」保存。`
          : `${name} 链接只预览，不保存。`,
      )
  for (const command of commandsFor(role, group))
    lines.push(`/${command.name} — ${command.description}`)
  return lines.join('\n')
}

// --- Texts -----------------------------------------------------------------

/** What a queued capture waits for: see `captureWaits`. */
export function waitLabel(waiting: string | undefined): string {
  if (waiting === 'retry') return '等待重试'
  if (waiting === 'paused') return '已暂停'
  if (waiting === 'rate_limit') return '限流中'
  return waiting ? '排队中' : '正在采集'
}

// --- Collections -----------------------------------------------------------

const INSTAGRAM_HANDLE = /^\w(?:[\w.]{0,28}\w)?$/
const X_HANDLE = /^\w{1,15}$/
const NUMERIC = /^\d+$/

export function root(collection: CollectionView): EntityView | undefined {
  return collection.graph?.entities.find(
    (e) => e.key === collection.graph!.root,
  )
}

export function isProfile(collection: CollectionView): boolean {
  const entity = root(collection)
  return !!entity && entity.type.endsWith('.profile')
}

function data(entity: EntityView | undefined): Record<string, unknown> {
  return (entity?.data ?? {}) as Record<string, unknown>
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')

/** The profile a collection is by (posts) or about (profiles). */
export function authorEntity(
  collection: CollectionView,
): EntityView | undefined {
  const graph = collection.graph
  if (!graph) return undefined
  const relation = graph.relations.find(
    (r) => r.source === graph.root && r.type === 'authored_by',
  )
  return relation
    ? graph.entities.find((e) => e.key === relation.target)
    : root(collection)
}

export function profileURL(entity: EntityView | undefined): string | undefined {
  if (!entity) return undefined
  const username = text(data(entity).username)
  if (entity.type === 'instagram.profile')
    return INSTAGRAM_HANDLE.test(username) && !username.includes('..')
      ? `https://www.instagram.com/${username}/`
      : undefined
  // Threads usernames are Instagram's.
  if (entity.type === 'threads.profile')
    return INSTAGRAM_HANDLE.test(username) && !username.includes('..')
      ? `https://www.threads.com/@${username}`
      : undefined
  if (entity.type === 'telegram.profile')
    return TELEGRAM_HANDLE.test(username)
      ? `https://t.me/${username}`
      : undefined
  if (entity.type === 'x.profile') {
    if (X_HANDLE.test(username)) return `https://x.com/${username}`
    if (NUMERIC.test(entity.external_id))
      return `https://x.com/i/user/${entity.external_id}`
  }
  return undefined
}

/** An account's name, username and bio, as far as it has them. */
export function profileHead(collection: CollectionView): {
  name: string
  username: string
  bio: string
} {
  const values = data(root(collection))
  return {
    name: text(values.name).trim() || collection.author_name?.trim() || '',
    username: text(values.username),
    bio: text(
      (values.metadata as Record<string, unknown> | undefined)?.description,
    ).trim(),
  }
}

/** The account's avatar a collection is about (profiles) or by (posts). */
export function avatarOf(
  entity: EntityView | undefined,
): AssetView | undefined {
  return entity?.assets?.find((a) => a.purpose === 'avatar')
}

function profileSections(collection: CollectionView): Section[] {
  const entity = root(collection)
  const { name, username, bio } = profileHead(collection)
  // Only what the profile has; the link stands in when it has nothing.
  const head = [name, username && `@${username}`].filter(Boolean).join('\n')
  if (!head && !bio) return [{ text: collection.url }]
  const url = profileURL(entity)
  return [
    {
      text: head,
      entities:
        url && name
          ? [{ type: 'text_link', offset: 0, length: name.length, url }]
          : [],
    },
    { text: bio },
  ]
}

export interface CollectionMessage extends Rendered {
  keyboard: Keyboard
  /**
   * The media a rich message shows within its text (an article's images,
   * `RichMedia.inText`), apart from those it opens with (`messageAssets`).
   */
  inText?: AssetView[]
}

/**
 * Of a rich message's characters, those left to the rest when an article's
 * body is cut to fit: notes added after (`withOversized`) and the fold's
 * summary.
 */
const SPARE_TEXT = 1000

/**
 * A button to the Mini App opening what `param` names; none without one
 * (`miniApp` is the bot's username while the web app is set up).
 */
export function miniAppButton(
  miniApp: string | undefined,
  text: string,
  param: string,
): InlineKeyboardButton[][] {
  return miniApp ? [[{ text, url: miniAppLink(miniApp, param) }]] : []
}

/**
 * The final message for a saved collection, before splitting. No ids in
 * it (the buttons carry them), and the post's text as it is, unquoted.
 */
export function collectionMessage(
  collection: CollectionView,
  state: string,
  options: {
    miniApp?: string
    reasons?: string[]
    platform?: string
    /**
     * A link fetched for a preview, not saved: what it lacks is said as
     * not fetched, without the reasons a saved one gives.
     */
    live?: boolean
  } = {},
): CollectionMessage {
  const sections: Section[] = []
  const article = isProfile(collection) ? undefined : articleOf(collection)
  // An article's sections come last, cut to what the rest leaves.
  if (isProfile(collection)) {
    sections.push(...profileSections(collection))
  } else if (!article) {
    const author = collection.author_name?.trim() ?? ''
    const body = collection.text.trim()
    // Only what the post has: no stand-in author.
    const head = author && body ? `${author}：\n` : author
    const url = profileURL(authorEntity(collection))
    sections.push({
      text: head + body,
      entities:
        url && author
          ? [{ type: 'text_link', offset: 0, length: author.length, url }]
          : [],
    })
  }
  if (options.live) {
    if (state === 'partial' || collection.warnings.length)
      sections.push({ text: '部分内容未能获取' })
  } else if (state === 'partial') sections.push({ text: '部分内容未保存' })
  const unavailable = collection.assets.filter(
    (a) => a.state === 'unavailable',
  ).length
  if (unavailable) sections.push({ text: `有${unavailable}个不可用的媒体` })
  const described = collection.assets.filter((a) => a.alt_text)
  if (described.length)
    sections.push({
      summary: '媒体描述',
      text: described
        .map((a) => `媒体 ${a.position + 1}：${a.alt_text}`)
        .join('\n'),
    })
  const reasons = new Set<string>()
  for (const reason of options.live
    ? []
    : [
        ...collection.warnings,
        ...collection.assets
          .filter((a) => a.state === 'failed' && a.error)
          .map((a) => a.error!),
        ...(options.reasons ?? []),
      ])
    reasons.add(reason)
  for (const reason of reasons)
    sections.push({ text: `未完整保存原因：${reason}` })
  let inText: AssetView[] | undefined
  if (article) {
    const head = articleSections(
      collection,
      article,
      {
        author: collection.author_name?.trim() ?? '',
        url: profileURL(authorEntity(collection)),
      },
      {
        text: RICH_TEXT - joinSections(sections).text.length - SPARE_TEXT,
        opens: sendableAssets(messageAssets(collection)).assets.length,
      },
    )
    // The title, opening and body before the notes.
    sections.unshift(...head.sections, ...(head.body ? [head.body] : []))
    if (head.inText.length) inText = head.inText
  }

  const source = isProfile(collection) ? hostLabel(options.platform) : '原帖'
  // One row: the original beside the way into midden.
  const keyboard: Keyboard = [
    [
      { text: source, url: collection.url },
      ...miniAppButton(
        options.miniApp,
        '在小程序中打开',
        startParam.collection(collection.id),
      ).flat(),
    ],
  ]
  return {
    ...rendered(sections, keyboard),
    keyboard,
    ...(inText && { inText }),
  }
}

/**
 * The media a message opens with. For a profile, Telegram shows only its
 * avatar; for an article, its cover and the post's other media, the
 * article's images being within its text (`CollectionMessage.inText`).
 */
export function messageAssets(collection: CollectionView): AssetView[] {
  if (!isProfile(collection)) {
    const article = articleOf(collection)
    return article ? articleAssets(collection, article) : collection.assets
  }
  const avatar = avatarOf(root(collection))
  return avatar ? [avatar] : []
}

// --- Progress --------------------------------------------------------------

export interface ProgressInput {
  submissionId: string
  collectionId: string
  url: string
  input: string
  rootState: string
  /** Why the first page failed, or its note when it is complete. */
  rootError: string
  total: number
  complete: number
  partial: number
  failed: number
  /** Members that only said again they are deleted or suspended. */
  known: number
  /** Saved members new to the library and already saved; absent if unknown. */
  added?: number
  updated?: number
  done: boolean
  stopped: boolean
  /** Its update is paused, or all background work is. */
  paused?: boolean
  /** Unfinished members waiting for the end of a rate limit. */
  limited?: number
  pageError: boolean
  /** The record that shows the progress: the update's when it is in one. */
  recordId?: string
  reasons: { reason: string; count: number }[]
}

const MAX_REASONS = 8
const REASON_LENGTH = 180

function cut(value: string, max: number): string {
  const chars = [...value]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : value
}

/**
 * The button to a link's page on its platform, named after it (`platform`
 * is its user-facing name, as `Platforms.nameOf` gives it).
 */
export function hostLabel(platform: string | undefined): string {
  return platform ? `在 ${platform} 查看` : '查看原链接'
}

/** The message tracking a profile (timeline) capture and its members. */
export function progressMessage(
  p: ProgressInput,
  options: { miniApp?: string; platform?: string } = {},
): Rendered {
  const sections: Section[] = []
  if (p.rootState === 'failed') {
    sections.push({
      text: `动态列表获取失败\n输入：${p.input}\n${p.rootError}`,
    })
  } else {
    const heading = p.stopped
      ? '采集已中止'
      : p.done
        ? '采集完成'
        : p.paused
          ? '已暂停'
          : '正在采集…'
    const running = Math.max(
      0,
      p.total - p.complete - p.partial - p.failed - p.known,
    )
    sections.push({ text: `${heading}\n${p.url}` })
    let counts = `本次 ${p.total} 项：已保存 ${p.complete} · 内容不完整 ${p.partial} · 失败 ${p.failed}${p.known ? ` · 原站已删除或封禁 ${p.known}` : ''} · 进行中 ${running}`
    if (p.limited && !p.done && !p.stopped) counts += `（限流中 ${p.limited}）`
    if (p.added !== undefined && p.added + (p.updated ?? 0) > 0)
      counts += `\n其中新增 ${p.added} · 更新 ${p.updated ?? 0}`
    sections.push({ text: counts })
  }
  if (p.pageError) sections.at(-1)!.text += '\n部分页面获取失败。'
  // A complete profile's note: why it has no posts (a protected account the
  // capture account may not see). No failure, so no reason below.
  if (p.rootState !== 'failed' && p.rootError)
    sections.push({ text: p.rootError })
  if (p.reasons.length) {
    const lines = p.reasons
      .slice(0, MAX_REASONS)
      .map(
        ({ reason, count }) => `• ${cut(reason, REASON_LENGTH)}（${count} 条）`,
      )
    if (p.reasons.length > MAX_REASONS)
      lines.push(`另有 ${p.reasons.length - MAX_REASONS} 类原因。`)
    sections.push({ summary: '未完整保存原因', text: lines.join('\n') })
  }
  const keyboard: Keyboard = [
    [{ text: hostLabel(options.platform), url: p.url }],
  ]
  if (!p.done && !p.stopped)
    keyboard.push([{ text: '中止', callback_data: stopData(p.submissionId) }])
  keyboard.push(
    ...miniAppButton(
      options.miniApp,
      '在小程序查看进度',
      startParam.record(p.recordId ?? p.submissionId),
    ),
    ...miniAppButton(
      options.miniApp,
      '在小程序中打开',
      startParam.collection(p.collectionId),
    ),
  )
  return rendered(sections, keyboard)
}

/** Stop a running profile capture: the bot's one button that acts. */
export const stopData = (submissionId: string) =>
  `/collection_stop ${submissionId}`
