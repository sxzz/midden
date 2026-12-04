import { safeURL, type Collection } from './api'
import { platformOf } from './platforms'
import { present } from './presentation'
import { isProfileEntity } from './relations'
import { collectionHref, shareURL } from './share'

// Which links a post's or an account's menu offers to copy, and in the Mini
// App to send to Telegram (LinkRows).
// @unocss-include: the icons' classes are written here.

export interface LinkChoice {
  key: 'origin' | 'site' | 'telegram' | 'public'
  label: string
  icon: string
  /** What the link is called, as in 「复制X链接」. */
  name: string
  /** Absent when the link cannot be used now. */
  url?: string
  /** Why not, where there is something to say. */
  reason?: string
}

export interface LinkContext {
  /** The slug of the collection's own public link. */
  slug?: string
  /**
   * In the Mini App, the bot's username (null without a running bot,
   * undefined until the server said); false in a browser.
   */
  bot: string | null | undefined | false
  /**
   * In a browser, the bot's username for someone with Telegram bound: the
   * Mini App's link, to open the collection there.
   */
  telegram?: string
}

const root = (collection: Collection) =>
  collection.graph?.entities.find((e) => e.key === collection.graph?.root)

/** Why the original no longer opens, as a refresh found it. */
function gone(collection: Collection): string | undefined {
  if (collection.source_state === 'suspended') return '已封禁'
  if (collection.source_state === 'deleted')
    return isProfileEntity(root(collection)) ? '账号不存在' : '已删除'
}

export function linkChoices(
  collection: Collection,
  { slug, bot, telegram }: LinkContext,
): LinkChoice[] {
  const choices: LinkChoice[] = []
  const original = safeURL(collection.url)
  if (original) {
    const platform = platformOf(root(collection)?.type ?? '')
    const label = platform?.name ?? '原网站'
    const reason = gone(collection)
    choices.push({
      key: 'origin',
      label,
      icon: platform?.icon ?? 'i-lucide-link',
      name: `${label}链接`,
      url: reason ? undefined : original,
      reason,
    })
  }
  // In the Mini App a page's address would open in a browser, signed out:
  // the bot's own link (as the server's `telegram/links.ts` builds it for
  // its buttons) opens the Mini App.
  choices.push({
    key: 'site',
    label: '本站',
    icon: 'i-lucide-house',
    name: '本站链接',
    url:
      bot === false
        ? new URL(collectionHref(collection.id), location.origin).href
        : bot
          ? `https://t.me/${bot}?startapp=c_${collection.id}`
          : undefined,
    reason: bot === null ? 'Bot未运行' : undefined,
  })
  if (telegram && bot === false)
    choices.push({
      key: 'telegram',
      label: 'Telegram',
      icon: 'i-ri-telegram-2-line',
      name: 'Telegram链接',
      url: `https://t.me/${telegram}?startapp=c_${collection.id}`,
    })
  if (slug)
    choices.push({
      key: 'public',
      label: '公开链接',
      icon: 'i-lucide-globe',
      name: '公开链接',
      url: shareURL(slug),
    })
  return choices
}

/** Characters of a post's first line that go with its link. */
const LINE = 100

/** What is sent with a link: an account's name, or a post's author and first line. */
export function shareText(collection: Collection): string {
  const { name, body } = present(collection)
  if (isProfileEntity(root(collection))) return name
  const line = body.trim().split('\n', 1)[0]!.trim()
  // By code points, so no emoji is cut in half.
  const chars = [...line]
  const short = chars.length > LINE ? `${chars.slice(0, LINE).join('')}…` : line
  return [name, short].filter(Boolean).join('：')
}
