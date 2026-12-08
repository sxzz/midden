import { safeError } from '#capture/errors.ts'
import { sha256Hex } from '#capture/json.ts'
import { ownRecord } from '#capture/owners.ts'
import { requestPreview, targetIdentity } from '#capture/preview.ts'
import { captureURL } from '#capture/records.ts'
import { stopCollection } from '#capture/related.ts'
import { AppError, isAppError } from '#errors.ts'
import { allowedOrigins } from '#http/origins.ts'
import { createPasskeyToken, dropPasskeyTokens } from '#http/passkeys.ts'
import { platformCollection } from '#library/link-lookup.ts'
import { libraryStats } from '#library/stats.ts'
import { createLoginToken, dropLoginTokens } from '#users/login-links.ts'
import { enqueueDelivery } from './delivery.ts'
import {
  channelButtons,
  channelOf,
  channelURL,
  type Forward,
  type ForwardedChannel,
} from './forwards.ts'
import { appURL, miniAppLink } from './links.ts'
import { parseLoginStart, type LoginStart } from './login-start.ts'
import {
  COMMANDS,
  helpText,
  type BotRole,
  type Keyboard,
} from './presentation.ts'
import { saveKey, saveSource } from './preview-save.ts'
import { PREVIEWS } from './previews.ts'
import { formatBytes } from './text.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { Principal } from '#users/principal.ts'
import type { GroupLimits } from './group-limits.ts'
import type { MessageEntity } from 'grammy/types'

/** Who sent a message: the admin, or a user whose Telegram is bound. */
export interface Sender {
  role: BotRole
  userId: string
}

export interface Request {
  command: string
  arg: string
  group: boolean
  chatId: string
  /** The message that asked (in groups, replies go to it). */
  messageId: number
  /**
   * It asked in an ephemeral message (an ephemeral command in a group),
   * which has no `messageId`: answers to the asker reply to this one.
   */
  ephemeralId?: number
  /**
   * A button pressed under a message sent in inline mode, which names no
   * chat: `chatId` is then the presser's private chat.
   */
  inlineMessageId?: string
  /** The asker's Telegram id: in groups, progress and errors are theirs. */
  from?: number
  updateId: number
  links: string[]
  /** A message forwarded to the bot in private: its channel post, or why not. */
  forward?: Forward
  /** Undefined: neither the admin nor bound, answered only in private. */
  sender: Sender | undefined
}

export interface Reply {
  /**
   * In a group, everyone sees it, like a capture's result; otherwise it is
   * for the asker alone (an ephemeral message), like errors and help.
   */
  public?: boolean
  text?: string
  entities?: MessageEntity[]
  keyboard?: Keyboard
  /**
   * What to take back when the reply could not be sent: the links it made
   * for nobody to open. The bot calls it; failing, it only leaves them to
   * expire.
   */
  unsent?: () => void
  /**
   * In a group, the asker's alone, which Telegram may refuse as an
   * ephemeral message: then it goes to their private chat as this
   * instead, never to the group. Without it, it is dropped.
   */
  privately?: string
}

export interface CommandContext {
  ctx: AccountsContext
  /** How many links are previewed in groups; none counted without it. */
  limits?: GroupLimits
  webAppUrl?: string
  /** The bot's username while the Mini App can sign in; its buttons need it. */
  miniApp?: string
  version: string
  now?: () => number
}

const MAX_LINKS = 200
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const GENERIC = '操作失败，使用 /help 查看用法。'
const NOT_HTTPS = '网页地址不是 https，无法发送链接。'

const REPOSITORY = 'https://github.com/sxzz/midden'
// Twin of REVISION in web/src/settings.ts (the server imports only types from
// @midden/shared). 40 hex (SHA-1) or 64 (SHA-256) object names.
const REVISION = /^([\da-f]{40}|[\da-f]{64})(-dirty)?$/

/**
 * A build revision as its short sha linked to the commit; anything else,
 * such as `dev`, as code. Telegram does not nest code inside a link.
 */
function versionLabel(version: string): {
  text: string
  entity: MessageEntity
} {
  const match = REVISION.exec(version)
  if (!match)
    return {
      text: version,
      entity: { type: 'code', offset: 0, length: version.length },
    }
  const text = match[1]!.slice(0, 7) + (match[2] ?? '')
  return {
    text,
    entity: {
      type: 'text_link',
      offset: 0,
      length: text.length,
      url: `${REPOSITORY}/commit/${match[1]}`,
    },
  }
}

function requireId(arg: string): string {
  if (!UUID.test(arg)) throw new AppError('invalid_request')
  return arg
}

/**
 * The Mini App's start. Buttons name what they open: 「打开小程序」 the
 * Mini App itself, 「在小程序中打开」 a post or an account in it.
 */
const openButton = (c: CommandContext): Keyboard =>
  c.miniApp ? [[{ text: '打开小程序', url: miniAppLink(c.miniApp) }]] : []

/**
 * For anyone neither the admin nor bound, in private: where to bind their
 * Telegram account, Settings -> Login Methods on the web.
 */
export const BIND_FIRST = '先在网页的「设置 → 登录方式」中绑定 Telegram。'

function stranger(c: CommandContext): Reply {
  let settings: URL | undefined
  try {
    settings = c.webAppUrl ? appURL(c.webAppUrl, '/settings/login') : undefined
  } catch {}
  return {
    text: BIND_FIRST,
    // Telegram takes no button to a plain http or local address.
    keyboard:
      settings?.protocol === 'https:'
        ? [[{ text: '打开设置', url: settings.href }]]
        : [],
  }
}

/** A message without a link a platform takes, in private. */
const UNSUPPORTED = '请发送支持的链接，或使用 /help。'

/** The sender as the web would see them: for whose records are theirs. */
export const principalOf = (sender: Sender): Principal => ({
  userId: sender.userId,
  role: sender.role,
  via: 'session',
})

/** Run one command; domain errors become the generic reply. */
export function handle(c: CommandContext, request: Request): Reply {
  const { sender } = request
  if (!sender) return stranger(c)
  const info = COMMANDS.find((command) => command.name === request.command)
  if (info && sender.role !== 'admin' && !info.users) return { text: GENERIC }
  if (request.group && info && !info.groups)
    return { text: '请在私聊中使用此命令。' }
  if (!request.group && info?.groupsOnly)
    return { text: '请在群组中使用此命令。' }
  try {
    return run(c, request, sender)
  } catch (error) {
    if (!isAppError(error))
      c.ctx.logger.error(
        { err: error, command: request.command },
        'command failed',
      )
    return { text: GENERIC }
  }
}

function deliverSubmission(
  c: CommandContext,
  request: Request,
  submissionId: string,
) {
  enqueueDelivery(c.ctx, {
    ref: submissionId,
    chatId: request.chatId,
    group: request.group,
    // Nobody else sees an ephemeral ask, so nothing everyone sees replies
    // to it.
    replyTo:
      request.group && !request.ephemeralId ? request.messageId : undefined,
    receiverId: request.from === undefined ? undefined : String(request.from),
  })
}

/**
 * A link that registers a passkey of the sender's without signing in, on
 * the web app's primary domain (`primaryOrigin`): a passkey works only on
 * the domain it was made on, and nobody is asked to pick one. The web's
 * Settings -> Login Methods adds one on any other domain, signed in there.
 * The token sits in the address's fragment, which browsers never send to
 * a server.
 */
function passkey(c: CommandContext, sender: Sender): Reply {
  const origin = primaryOrigin(c)
  if (!origin.startsWith('https://')) return { text: origin }
  const { db } = c.ctx
  const token = createPasskeyToken(
    db,
    sender.userId,
    origin,
    (c.now ?? Date.now)(),
  )
  return {
    text: `为 ${new URL(origin).host} 添加通行密钥，10 分钟内有效。`,
    keyboard: [[{ text: '在浏览器中添加', url: `${origin}/passkey#${token}` }]],
    unsent: () => dropPasskeyTokens(db, sender.userId),
  }
}

/**
 * The web app's primary domain, WEB_APP_URL's, which comes first among the
 * origins (or the first https one when that is not https), or what to say
 * when there is none. Only https: Telegram takes no button to a plain http
 * or local address and refuses the whole message, whose text, tokens and
 * all, would then be an error's to carry around.
 */
function primaryOrigin(c: CommandContext): string {
  const all = allowedOrigins(c.ctx.db, c.webAppUrl)
  if (all.length === 0) return '服务器未配置网页地址。'
  return all.find((origin) => origin.startsWith('https://')) ?? NOT_HTTPS
}

/**
 * A link that signs a browser in as the sender, for a new device or one
 * with no passkey: Telegram is their login method there too. One domain's,
 * good once; the token sits in the fragment, as a /passkey link's does.
 * The login page's link names its own origin (`start`); a bare /login
 * gets the primary one (`primaryOrigin`).
 */
function login(c: CommandContext, sender: Sender, start: LoginStart): Reply {
  if (allowedOrigins(c.ctx.db, c.webAppUrl).length === 0)
    return { text: '服务器未配置网页地址。' }
  if (start === 'unknown')
    return { text: '无法识别要登录的网页地址，请从网页的登录页重新打开。' }
  const origin = start === 'unsaid' ? primaryOrigin(c) : start.origin
  // Telegram takes no button to a plain http or local address.
  if (!origin.startsWith('https://')) return { text: NOT_HTTPS }
  const { db } = c.ctx
  const token = createLoginToken(
    db,
    sender.userId,
    origin,
    (c.now ?? Date.now)(),
  )
  return {
    text: `登录 ${new URL(origin).host}，10 分钟内有效，只能用一次。`,
    keyboard: [[{ text: '在浏览器中登录', url: `${origin}/login#${token}` }]],
    unsent: () => dropLoginTokens(db, sender.userId),
  }
}

/**
 * The library as a whole, as the web's archive stats have it without what is
 * by time: the same site-wide totals for the admin and every bound user,
 * read-only, in private and in groups.
 */
function usage(c: CommandContext): Reply {
  const stats = libraryStats(c.ctx.db, {}, (c.now ?? Date.now)())
  const number = (n: number) => n.toLocaleString('en-US')
  return {
    // A result, as a capture's is: the group sees it.
    public: true,
    text: [
      `动态：${number(stats.posts)}`,
      `账号：${number(stats.accounts)}`,
      `含图片的动态：${number(stats.with_images)}`,
      `含视频的动态：${number(stats.with_videos)}`,
      `已用空间：${formatBytes(stats.used_bytes)}`,
    ].join('\n'),
  }
}

function run(c: CommandContext, request: Request, sender: Sender): Reply {
  switch (request.command) {
    case 'start':
    case 'help': {
      // The login page's link to the bot (`t.me/<bot>?start=login_<id>`),
      // whose Start button sends this: /login for the page's origin.
      if (request.command === 'start') {
        const start = parseLoginStart(
          request.arg,
          allowedOrigins(c.ctx.db, c.webAppUrl),
        )
        if (start) return login(c, sender, start)
      }
      let text = helpText(
        sender.role,
        request.group,
        c.ctx.platforms
          .all()
          .filter((p) => p.linkAction === 'preview')
          .map((p) => ({
            name: p.description.displayName,
            saves: !p.previewOnly,
          })),
      )
      const entities: MessageEntity[] = []
      if (request.command === 'start') {
        text += '\n\n版本：'
        const version = versionLabel(c.version)
        entities.push({ ...version.entity, offset: text.length })
        text += version.text
      }
      return { text, entities, keyboard: openButton(c) }
    }
    case 'save':
      return save(c, request)
    case 'p':
      return previewLinks(c, request)
    case 'passkey':
      return passkey(c, sender)
    case 'login':
      return login(c, sender, 'unsaid')
    case 'usage':
      return usage(c)
    // Stop button on a running profile capture's message: a button, no command.
    // One's own capture, as on the web (Q141).
    case 'collection_stop':
      ownRecord(c.ctx.db, principalOf(sender), requireId(request.arg), 'write')
      stopCollection(c.ctx, request.arg)
      deliverSubmission(c, request, request.arg)
      return { text: '已中止。' }
    // The 「收藏」 button under a link previewed.
    case 'preview_save':
      return savePreview(c, request, sender)
    // The button under a forwarded channel post.
    case 'channel_save': {
      const channel = channelOf(request.arg)
      if (!channel) throw new AppError('invalid_request')
      return saveChannel(c, request, channel)
    }
    default:
      throw new AppError('unsupported')
  }
}

/** Capture a forwarded post's whole channel, as its link would. */
function saveChannel(
  c: CommandContext,
  request: Request,
  channel: ForwardedChannel,
): Reply {
  try {
    const job = captureURL(
      c.ctx,
      channelURL(channel),
      request.sender!.userId,
      `${request.updateId}:channel:${channel.id}`,
    )
    deliverSubmission(c, request, job.submissionId)
    return {}
  } catch (error) {
    return { text: safeError(error) }
  }
}

/** An ask in a group past its previews' limits (`group-limits.ts`). */
export const GROUP_BUSY = '本群预览太频繁，请稍后再试。'

/**
 * Show links without saving them (`capture/preview.ts`), up to `PREVIEWS`
 * of them: one in the library from its saved version, any other fetched
 * for the asker (who may be bound to nobody, in a group whose links are
 * previewed). Each is a delivery of its own.
 *
 * In private and when asked aloud in a group (`active`: @Bot, a reply to
 * it, /p), all is in the open: the progress, a reply to the asker, is
 * edited into the preview or why not, and what cannot be previewed is
 * said at once. A link merely posted in a group whose links are previewed
 * (passive) shows only its preview to everyone; its progress and failure
 * are the poster's alone, and nothing else is said. In groups, but for the
 * admin, previews are limited (`GroupLimits`), and a link posted again
 * within a day is passed over unless asked for.
 */
export function previewLinks(
  c: CommandContext,
  request: Request,
  active = true,
): Reply {
  const { ctx } = c
  const { sender } = request
  const admin = sender?.role === 'admin'
  const limits = request.group ? c.limits : undefined
  const seen = new Set<string>()
  const errors: string[] = []
  for (const link of request.links) {
    let identity: string
    try {
      identity = targetIdentity(ctx.platforms.resolve(link).target)
    } catch {
      continue
    }
    if (seen.has(identity)) continue
    if (seen.add(identity).size > PREVIEWS) break
    const room = limits?.room(request.chatId, request.from, identity, {
      exempt: admin,
      repeat: !active,
    })
    if (room === 'seen') continue
    if (room === 'busy') {
      errors.push(GROUP_BUSY)
      break
    }
    const saved = platformCollection(ctx, link)
    try {
      const ref =
        saved ??
        requestPreview(ctx, {
          url: link,
          userId: sender?.userId ?? null,
          admin,
        }).id
      enqueueDelivery(ctx, {
        kind: saved ? 'preview_saved' : 'preview',
        ref,
        ...previewTarget(request, active),
      })
      limits?.count(request.chatId, request.from, identity, admin)
    } catch (error) {
      errors.push(isAppError(error) ? error.message : safeError(error))
    }
  }
  if (request.group && !active) {
    if (errors.length)
      ctx.logger.debug(
        { chat: request.chatId, errors },
        'telegram group links not previewed',
      )
    return {}
  }
  // Asked aloud in a group: answered aloud.
  const aloud = request.group ? { public: true } : {}
  if (errors.length) return { ...aloud, text: [...new Set(errors)].join('\n') }
  if (!request.links.length)
    return { ...aloud, text: '请在 /p 后附上要预览的链接。' }
  // Links, none of them one a platform takes: as when sent to be saved.
  if (!seen.size) return { ...aloud, text: UNSUPPORTED }
  return {}
}

/** Where a preview's messages go: see `previewLinks`. */
function previewTarget(request: Request, active: boolean) {
  if (!request.group) return { chatId: request.chatId }
  // Nobody else sees an ephemeral ask, so nothing everyone sees replies
  // to it.
  const replyTo = request.ephemeralId ? undefined : request.messageId
  if (active && !request.ephemeralId) return { chatId: request.chatId, replyTo }
  return {
    chatId: request.chatId,
    group: true,
    replyTo,
    receiverId: request.from === undefined ? undefined : String(request.from),
  }
}

/**
 * Save a link previewed, for whoever pressed its 「收藏」 (the admin or a
 * bound user, each as themselves): a capture as sending its link would
 * start, the default options for an account. Nothing of it is said but
 * the preview's keyboard following it, and a failure, the presser's
 * (`save_button`). Pressing again starts nothing new, unless it failed.
 */
function savePreview(
  c: CommandContext,
  request: Request,
  sender: Sender,
): Reply {
  const { db } = c.ctx
  const source = saveSource(db, requireId(request.arg))
  if (!source) return { text: '这个预览已过期，请重新发送链接。' }
  let submissionId: string
  try {
    submissionId = captureURL(
      c.ctx,
      source.input,
      sender.userId,
      saveKey(db, source.id, sender.userId),
    ).submissionId
  } catch (error) {
    return { text: isAppError(error) ? error.message : safeError(error) }
  }
  enqueueDelivery(c.ctx, {
    kind: 'save_button',
    ref: submissionId,
    chatId: request.chatId,
    group: request.group,
    // The preview, whose keyboard it edits and its failure replies to;
    // sent in inline mode, by its own id.
    ...(request.inlineMessageId
      ? { inlineMessageId: request.inlineMessageId }
      : { replyTo: request.messageId }),
    receiverId: request.from === undefined ? undefined : String(request.from),
  })
  return {}
}

function save(c: CommandContext, request: Request): Reply {
  const { ctx } = c
  const forward = request.forward
  // A forwarded channel post is that post, not the links in its text.
  if (forward && 'post' in forward)
    request = { ...request, links: [forward.post] }
  if (request.links.length > MAX_LINKS) return { text: '每次最多 200 个链接。' }
  const seen = new Set<string>()
  const errors: string[] = []
  // Links of a platform that previews them first (`linkAction`).
  const previewed: string[] = []
  let count = 0
  for (const link of request.links) {
    let identity: string
    try {
      const { platform, target } = ctx.platforms.resolve(link)
      if (platform.linkAction === 'preview') {
        previewed.push(link)
        continue
      }
      // A profile named by handle is the same request in any letter case.
      identity = targetIdentity(target)
    } catch {
      continue
    }
    if (seen.has(identity)) continue
    seen.add(identity)
    try {
      const job = captureURL(
        ctx,
        link,
        request.sender!.userId,
        `${request.updateId}:${sha256Hex(identity)}`,
      )
      deliverSubmission(c, request, job.submissionId)
      count++
    } catch (error) {
      errors.push(safeError(error))
    }
  }
  const preview = previewed.length
    ? previewLinks(c, { ...request, links: previewed })
    : {}
  if (errors.length || preview.text)
    return {
      text: [...errors, preview.text].filter(Boolean).join('\n'),
    }
  if (previewed.length) return {}
  // A forward of something else than a channel post says why, unless a
  // link in it was saved.
  if (count === 0 && !request.group)
    return {
      text: forward && 'refused' in forward ? forward.refused : UNSUPPORTED,
    }
  if (forward && 'post' in forward)
    return {
      text: `来自频道「${forward.channel.title || forward.channel.username || forward.channel.id}」。`,
      keyboard: channelButtons(forward.channel),
    }
  return {}
}
