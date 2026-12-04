import { safeError } from '#capture/errors.ts'
import { sha256Hex } from '#capture/json.ts'
import { ownRecord } from '#capture/owners.ts'
import { captureURL } from '#capture/records.ts'
import { stopCollection } from '#capture/related.ts'
import { AppError, isAppError } from '#errors.ts'
import { allowedOrigins } from '#http/origins.ts'
import { createPasskeyTokens, dropPasskeyTokens } from '#http/passkeys.ts'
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
  commandsFor,
  helpText,
  type BotRole,
  type Keyboard,
} from './presentation.ts'
import { formatBytes } from './text.ts'
import { USAGE_HTML } from './widget-html.ts'
import { usageData } from './widgets.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { Principal } from '#users/principal.ts'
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
   * In a private chat, shown as this widget (Bot API 10.4) with the text as
   * its caption, which clients without widgets show; the text alone where
   * Telegram refuses the widget.
   */
  widget?: { html: string; data: string }
  /**
   * What to take back when the reply could not be sent: the links it made
   * for nobody to open. The bot calls it; failing, it only leaves them to
   * expire.
   */
  unsent?: () => void
}

export interface CommandContext {
  ctx: AccountsContext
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
const REVISION = /^([\da-f]{40})(-dirty)?$/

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

/** The Open button: the Mini App's start. */
const openButton = (c: CommandContext): Keyboard =>
  c.miniApp ? [[{ text: '打开', url: miniAppLink(c.miniApp) }]] : []

/**
 * For anyone neither the admin nor bound, in private: where to bind their
 * Telegram account, Settings -> Login Methods on the web.
 */
function stranger(c: CommandContext): Reply {
  let settings: URL | undefined
  try {
    settings = c.webAppUrl ? appURL(c.webAppUrl, '/settings/login') : undefined
  } catch {}
  return {
    text: '先在网页的「设置 → 登录方式」中绑定 Telegram。',
    // Telegram takes no button to a plain http or local address.
    keyboard:
      settings?.protocol === 'https:'
        ? [[{ text: '打开设置', url: settings.href }]]
        : [],
  }
}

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
  if (info && !commandsFor(sender.role, false).includes(info))
    return { text: GENERIC }
  if (request.group && info && !info.groups)
    return { text: '请在私聊中使用此命令。' }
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
 * Links that register a passkey of the sender's without signing in, one
 * per domain: a passkey works only on the domain it was made on. The token
 * sits in the address's fragment, which browsers never send to a server.
 */
function passkey(c: CommandContext, sender: Sender): Reply {
  const origins = linkOrigins(c)
  if (typeof origins === 'string') return { text: origins }
  const { db } = c.ctx
  const links = createPasskeyTokens(
    db,
    sender.userId,
    origins,
    (c.now ?? Date.now)(),
  )
  return {
    text: '添加通行密钥，10 分钟内有效。',
    keyboard: links.map(({ origin, token }) => [
      { text: new URL(origin).host, url: `${origin}/passkey#${token}` },
    ]),
    unsent: () => dropPasskeyTokens(db, sender.userId),
  }
}

/**
 * The domains a link command makes links for, or what to say when there
 * is none. Only https ones: Telegram takes no button to a plain http or
 * local address and refuses the whole message, whose text, tokens and all,
 * would then be an error's to carry around.
 */
function linkOrigins(c: CommandContext): string[] | string {
  const all = allowedOrigins(c.ctx.db, c.webAppUrl)
  if (all.length === 0) return '服务器未配置网页地址。'
  const secure = all.filter((origin) => origin.startsWith('https://'))
  return secure.length ? secure : NOT_HTTPS
}

/**
 * A link that signs a browser in as the sender, for a new device or one
 * with no passkey: Telegram is their login method there too. One domain's,
 * good once; the token sits in the fragment, as a /passkey link's does.
 * The login page's link names its own origin (`start`); a bare /login
 * gets the web app's primary one, WEB_APP_URL's, which comes first among
 * the origins (or the first https one when that is not https).
 */
function login(c: CommandContext, sender: Sender, start: LoginStart): Reply {
  const all = allowedOrigins(c.ctx.db, c.webAppUrl)
  if (all.length === 0) return { text: '服务器未配置网页地址。' }
  if (start === 'unknown')
    return { text: '无法识别要登录的网页地址，请从网页的登录页重新打开。' }
  // Telegram takes no button to a plain http or local address.
  const https = (origin: string) => origin.startsWith('https://')
  const origin = start === 'unsaid' ? all.find(https) : start.origin
  if (!origin || !https(origin)) return { text: NOT_HTTPS }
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
function usage(c: CommandContext, request: Request): Reply {
  const now = (c.now ?? Date.now)()
  const stats = libraryStats(c.ctx.db, {}, now)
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
    // In private, a dashboard: these, captures per day and the jobs now,
    // which it asks for afresh in the reader's own days when shown.
    ...(request.group
      ? {}
      : { widget: { html: USAGE_HTML, data: usageData(c.ctx.db, 0, now) } }),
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
      let text = helpText(sender.role, request.group)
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
    case 'passkey':
      return passkey(c, sender)
    case 'login':
      return login(c, sender, 'unsaid')
    case 'usage':
      return usage(c, request)
    // Stop button on a running profile capture's message: a button, no command.
    // One's own capture, as on the web (Q141).
    case 'collection_stop':
      ownRecord(c.ctx.db, principalOf(sender), requireId(request.arg), 'write')
      stopCollection(c.ctx, request.arg)
      deliverSubmission(c, request, request.arg)
      return { text: '已中止。' }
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

function save(c: CommandContext, request: Request): Reply {
  const { ctx } = c
  const forward = request.forward
  // A forwarded channel post is that post, not the links in its text.
  if (forward && 'post' in forward)
    request = { ...request, links: [forward.post] }
  if (request.links.length > MAX_LINKS) return { text: '每次最多 200 个链接。' }
  const seen = new Set<string>()
  const errors: string[] = []
  let count = 0
  for (const link of request.links) {
    let identity: string
    try {
      const { target } = ctx.platforms.resolve(link)
      identity = [
        target.platform,
        target.kind,
        target.objectScope,
        // A profile named by handle is the same request in any letter case.
        target.externalId || `@${target.handle!.toLowerCase()}`,
      ].join('|')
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
  if (errors.length) return { text: errors.join('\n') }
  // A forward of something else than a channel post says why, unless a
  // link in it was saved.
  if (count === 0 && !request.group)
    return {
      text:
        forward && 'refused' in forward
          ? forward.refused
          : '请发送支持的链接，或使用 /help。',
    }
  if (forward && 'post' in forward)
    return {
      text: `来自频道「${forward.channel.title || forward.channel.username || forward.channel.id}」。`,
      keyboard: channelButtons(forward.channel),
    }
  return {}
}
