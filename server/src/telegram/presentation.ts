import { usernamePattern as TELEGRAM_HANDLE } from '#platforms/telegram/resolve.ts'
import { miniAppLink, startParam } from './links.ts'
import type { CollectionView, EntityView } from '#library/views.ts'
import type { InlineKeyboardButton, MessageEntity } from 'grammy/types'

export type Keyboard = InlineKeyboardButton[][]

export interface Rendered {
  text: string
  entities: MessageEntity[]
  keyboard?: Keyboard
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
}

export const COMMANDS: CommandInfo[] = [
  { name: 'start', description: '开始使用', users: true, groups: false },
  { name: 'save', description: '保存动态', users: true, groups: true },
  {
    name: 'usage',
    description: '查看收藏库统计',
    users: false,
    groups: false,
  },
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
  { name: 'help', description: '查看使用帮助', users: true, groups: true },
]

/** The commands `role` may use in a private chat or a group. */
export function commandsFor(role: BotRole, group: boolean): CommandInfo[] {
  return COMMANDS.filter(
    (c) => (role === 'admin' || c.users) && (!group || c.groups),
  )
}

export function helpText(role: BotRole, group: boolean): string {
  const lines = [
    // A forward is read in private only (`forwards.ts`).
    group
      ? '发送支持的平台链接保存内容（每次最多 200 个）。'
      : '发送支持的平台链接保存内容（每次最多 200 个），或转发频道的动态。',
  ]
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

function root(collection: CollectionView): EntityView | undefined {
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

function profileText(collection: CollectionView): Rendered {
  const entity = root(collection)
  const values = data(entity)
  const name = text(values.name).trim() || collection.author_name?.trim() || ''
  const username = text(values.username)
  const bio = text(
    (values.metadata as Record<string, unknown> | undefined)?.description,
  ).trim()
  // Only what the profile has; the link stands in when it has nothing.
  const head = [name, username && `@${username}`].filter(Boolean).join('\n')
  const body = [head, bio].filter(Boolean).join('\n\n') || collection.url
  const url = profileURL(entity)
  return {
    text: body,
    entities:
      url && name
        ? [{ type: 'text_link', offset: 0, length: name.length, url }]
        : [],
  }
}

export interface CollectionMessage extends Rendered {
  keyboard: Keyboard
}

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

/** The final message for a saved collection, before splitting. */
export function collectionMessage(
  collection: CollectionView,
  state: string,
  options: { miniApp?: string; reasons?: string[]; platform?: string } = {},
): CollectionMessage {
  const blocks: string[] = []
  let entities: MessageEntity[] = []
  if (isProfile(collection)) {
    const profile = profileText(collection)
    blocks.push(profile.text)
    entities = profile.entities
  } else {
    const author = collection.author_name?.trim() ?? ''
    const body = collection.text.trim()
    // Only what the post has: no stand-in author.
    const head = author && body ? `${author}：\n` : author
    blocks.push(collection.id)
    if (head || body) blocks.push(head + body)
    entities.push({ type: 'code', offset: 0, length: collection.id.length })
    const url = profileURL(authorEntity(collection))
    const authorAt = collection.id.length + 2
    if (url && author)
      entities.push({
        type: 'text_link',
        offset: authorAt,
        length: author.length,
        url,
      })
    if (body)
      entities.push({
        type: 'blockquote',
        offset: authorAt + head.length,
        length: body.length,
      })
  }
  if (state === 'partial') blocks.push('部分内容未保存')
  const unavailable = collection.assets.filter(
    (a) => a.state === 'unavailable',
  ).length
  if (unavailable) blocks.push(`有${unavailable}个不可用的媒体`)
  for (const asset of collection.assets)
    if (asset.alt_text)
      blocks.push(`媒体 ${asset.position + 1} 描述：${asset.alt_text}`)
  const reasons = new Set<string>()
  for (const reason of [
    ...collection.warnings,
    ...collection.assets
      .filter((a) => a.state === 'failed' && a.error)
      .map((a) => a.error!),
    ...(options.reasons ?? []),
  ])
    reasons.add(reason)
  for (const reason of reasons) blocks.push(`未完整保存原因：${reason}`)

  const source = isProfile(collection) ? hostLabel(options.platform) : '原帖'
  const keyboard: Keyboard = [
    [{ text: source, url: collection.url }],
    ...miniAppButton(
      options.miniApp,
      '在小程序中打开',
      startParam.collection(collection.id),
    ),
  ]
  return { text: blocks.join('\n\n'), entities, keyboard }
}

/** For a profile, Telegram shows only its avatar. */
export function messageAssets(collection: CollectionView) {
  if (!isProfile(collection)) return collection.assets
  const avatar = root(collection)?.assets?.find((a) => a.purpose === 'avatar')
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
  let body: string
  if (p.rootState === 'failed') {
    body = `动态列表获取失败\n输入：${p.input}\n${p.rootError}`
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
    body = `${heading}\n${p.url}\n\n本次 ${p.total} 项：已保存 ${p.complete} · 内容不完整 ${p.partial} · 失败 ${p.failed}${p.known ? ` · 原站已删除或封禁 ${p.known}` : ''} · 进行中 ${running}`
    if (p.limited && !p.done && !p.stopped) body += `（限流中 ${p.limited}）`
    if (p.added !== undefined && p.added + (p.updated ?? 0) > 0)
      body += `\n其中新增 ${p.added} · 更新 ${p.updated ?? 0}`
  }
  if (p.pageError) body += '\n部分页面获取失败。'
  // A complete profile's note: why it has no posts (a protected account the
  // capture account may not see). No failure, so no reason below.
  if (p.rootState !== 'failed' && p.rootError) body += `\n\n${p.rootError}`
  if (p.reasons.length) {
    body += '\n\n未完整保存原因：'
    for (const { reason, count } of p.reasons.slice(0, MAX_REASONS))
      body += `\n• ${cut(reason, REASON_LENGTH)}（${count} 条）`
    if (p.reasons.length > MAX_REASONS)
      body += `\n另有 ${p.reasons.length - MAX_REASONS} 类原因。`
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
  return { text: body, entities: [], keyboard }
}

/** Stop a running profile capture: the bot's one button that acts. */
export const stopData = (submissionId: string) =>
  `/collection_stop ${submissionId}`
