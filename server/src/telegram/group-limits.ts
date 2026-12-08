// How many links the bot previews in groups, kept in this process alone:
// a restart forgets them, which costs at most one more round of previews.

/** A window of `ms` in which at most `count` previews are shown. */
interface Window {
  of: 'chat' | 'member'
  count: number
  ms: number
}

const MINUTE = 60_000
/** Per group and per member (in any group); the admin is not counted. */
export const GROUP_WINDOWS: readonly Window[] = [
  { of: 'chat', count: 5, ms: 5 * MINUTE },
  { of: 'chat', count: 20, ms: 60 * MINUTE },
  { of: 'member', count: 5, ms: 10 * MINUTE },
]
const LONGEST = Math.max(...GROUP_WINDOWS.map((w) => w.ms))
/** A link previewed in a group is not previewed there again for a day. */
export const GROUP_REPEAT = 24 * 60 * MINUTE

export type Room = 'ok' | 'seen' | 'busy'

export class GroupLimits {
  readonly #now: () => number
  /** When each chat's and member's previews were shown, oldest first. */
  readonly #shown = new Map<string, number[]>()
  /** When each link (its target's identity) was last previewed, by chat. */
  readonly #seen = new Map<string, Map<string, number>>()

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /**
   * Whether `identity` may be previewed in `chat` for `member` now:
   * `seen` when it was there within a day (only where `repeat` says so;
   * never for the admin, `exempt`), `busy` past a window. Counts nothing.
   */
  room(
    chat: string,
    member: number | undefined,
    identity: string,
    options: { exempt: boolean; repeat: boolean },
  ): Room {
    if (options.exempt) return 'ok'
    const now = this.#now()
    const at = this.#seen.get(chat)?.get(identity)
    if (options.repeat && at !== undefined && now - at < GROUP_REPEAT)
      return 'seen'
    for (const window of GROUP_WINDOWS) {
      const key = keyOf(window, chat, member)
      if (!key) continue
      const within = this.#recent(key, now).filter((at) => now - at < window.ms)
      if (within.length >= window.count) return 'busy'
    }
    return 'ok'
  }

  /** A preview shown: counted, unless the admin's, and its link seen. */
  count(
    chat: string,
    member: number | undefined,
    identity: string,
    exempt: boolean,
  ): void {
    const now = this.#now()
    let seen = this.#seen.get(chat)
    if (!seen) this.#seen.set(chat, (seen = new Map()))
    for (const [id, at] of seen) if (now - at >= GROUP_REPEAT) seen.delete(id)
    seen.set(identity, now)
    if (exempt) return
    const keys = new Set(
      GROUP_WINDOWS.flatMap((window) => keyOf(window, chat, member) ?? []),
    )
    for (const key of keys) {
      const times = this.#recent(key, now)
      times.push(now)
      this.#shown.set(key, times)
    }
  }

  /** A group that became a supergroup keeps what it had. */
  move(from: string, to: string): void {
    const seen = this.#seen.get(from)
    if (seen) this.#seen.set(to, seen)
    this.#seen.delete(from)
    const shown = this.#shown.get(`chat:${from}`)
    if (shown) this.#shown.set(`chat:${to}`, shown)
    this.#shown.delete(`chat:${from}`)
  }

  /** The times under `key` within the longest window; older ones go. */
  #recent(key: string, now: number): number[] {
    const times = (this.#shown.get(key) ?? []).filter(
      (at) => now - at < LONGEST,
    )
    if (times.length) this.#shown.set(key, times)
    else this.#shown.delete(key)
    return times
  }
}

function keyOf(
  window: Window,
  chat: string,
  member: number | undefined,
): string | undefined {
  if (window.of === 'chat') return `chat:${chat}`
  return member === undefined ? undefined : `member:${member}`
}
