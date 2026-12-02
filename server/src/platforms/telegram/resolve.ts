import { ResolveResponse } from '../protocol.ts'
import { status } from '../rpc.ts'
import { ProviderError } from './errors.ts'

export const hosts = ['t.me', 'telegram.me', 'www.t.me']

/** A public username: a letter, then letters, digits and underscores. */
export const usernamePattern = /^[a-z]\w{3,31}$/i
const NUMBER = /^[1-9]\d{0,17}$/
// First path segments that are Telegram's own pages, not usernames.
const reserved = new Set([
  'joinchat',
  'addstickers',
  'addemoji',
  'addtheme',
  'addlist',
  'share',
  'proxy',
  'socks',
  'login',
  'setlanguage',
  'bg',
  'invoice',
  'giftcode',
  'boost',
  'confirmphone',
  'contact',
  'iv',
  'msg',
  'call',
  'm',
  'a',
  'k',
  'z',
])

/** `handle:` marks an identity known by username only, until captured. */
export const HANDLE = 'handle:'

/** The id of a post: its channel and its message there. */
export const postId = (channel: string, message: number | string) =>
  `${channel}:${message}`

/** A post's address by its channel's id, which resolves without asking. */
export const postLink = (channel: string, message: number | string) =>
  `https://t.me/c/${channel}/${message}`

/** A channel's address by its id (not one Telegram itself opens). */
export const channelLink = (channel: string) => `https://t.me/c/${channel}`

/** What a link names, before any target is made of it. */
export interface Link {
  /** The channel's id (`t.me/c/…`), or else its username, lower case. */
  channel: { id: string } | { username: string }
  /** The message, for a post link. */
  message?: number
}

const profile = (url: string, externalId: string) =>
  ResolveResponse.fromPartial({
    url,
    platform: 'telegram',
    kind: 'profile',
    externalId,
    refreshOnSubmit: true,
    collection: true,
  })
const post = (url: string, externalId: string) =>
  ResolveResponse.fromPartial({
    url,
    platform: 'telegram',
    kind: 'post',
    externalId,
  })

/** Read a t.me link: a channel or one of its posts. */
export function parseLink(raw: string): Link {
  try {
    const url = new URL(raw.trim())
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      !hosts.includes(url.hostname.toLowerCase())
    )
      throw new Error('host')
    const parts = url.pathname.split('/').filter(Boolean)
    // t.me/s/<channel>[/<n>] is the web preview of the same thing.
    if (parts[0] === 's') parts.shift()
    if (parts[0] === 'c') {
      // t.me/c/<channel id>[/<n>]; a topic link has one segment more.
      const [, id, message, ...rest] = parts
      if (!id || !NUMBER.test(id) || rest.length) throw new Error('id')
      if (message === undefined) return { channel: { id } }
      if (!NUMBER.test(message)) throw new Error('message')
      return { channel: { id }, message: Number(message) }
    }
    const [name, message, ...rest] = parts
    if (
      !name ||
      rest.length ||
      !usernamePattern.test(name) ||
      reserved.has(name.toLowerCase())
    )
      throw new Error('username')
    const channel = { username: name.toLowerCase() }
    if (message === undefined) return { channel }
    if (!NUMBER.test(message)) throw new Error('message')
    return { channel, message: Number(message) }
  } catch {
    throw new ProviderError(
      status.INVALID_ARGUMENT,
      '不支持的 Telegram 链接：只支持频道和频道动态的链接',
    )
  }
}

/**
 * A link's target. A channel named by its id is known at once; one named
 * by its username is `handle:<username>` until a capture says its id.
 */
export function resolveTarget(raw: string): ResolveResponse {
  const link = parseLink(raw)
  if ('id' in link.channel) {
    const { id } = link.channel
    return link.message === undefined
      ? profile(channelLink(id), id)
      : post(postLink(id, link.message), postId(id, link.message))
  }
  const { username } = link.channel
  return link.message === undefined
    ? profile(`https://t.me/${username}`, `${HANDLE}${username}`)
    : post(
        `https://t.me/${username}/${link.message}`,
        `${HANDLE}${username}:${link.message}`,
      )
}
