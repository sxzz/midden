import { AppError } from '#errors.ts'
import {
  isProviderFailure,
  type Platform,
  type RelationList,
} from './platform.ts'
import { status } from './rpc.ts'
import type { Provider, ResolveResponse } from './protocol.ts'

export function supports(provider: Provider, name: string, major = 1): boolean {
  return provider.capabilities.some((c) => c.name === name && c.major === major)
}

/**
 * Pointers into each platform's profile data at the size of each list, by
 * adapter id. Plain data, so the read threads, which have no platforms, are
 * given it.
 */
export type CountPointers = Record<string, Record<RelationList, string>>

/** The entity types of the platforms: which are posts, which accounts. */
export interface TypeCatalog {
  platforms: string[]
  posts: string[]
  accounts: string[]
  /** Platforms with a public source, which needs no account. */
  publicSources: string[]
}

/** What the read threads know of the platforms. */
export type PlatformFacts = Pick<Platforms, 'countPointers' | 'types'>

/** The platforms this server captures from, routed by URL host. */
export class Platforms {
  readonly #byId = new Map<string, Platform>()
  readonly #byHost = new Map<string, Platform>()
  readonly #counts: CountPointers = {}

  constructor(platforms: Platform[]) {
    for (const platform of platforms) {
      const id = platform.description.adapterId
      if (this.#byId.has(id)) throw new Error(`duplicate platform ${id}`)
      this.#byId.set(id, platform)
      if (platform.relations) this.#counts[id] = platform.relations.counts
      for (const host of platform.description.hosts) {
        const key = host.toLowerCase()
        if (this.#byHost.has(key)) throw new Error(`ambiguous host ${host}`)
        this.#byHost.set(key, platform)
      }
    }
  }

  countPointers(): CountPointers {
    return this.#counts
  }

  /** Their entity types, as lists of posts and accounts read them. */
  types(): TypeCatalog {
    const all = this.all()
    const names = all.flatMap((p) =>
      p.description.entityTypes.map((t) => t.name),
    )
    return {
      platforms: all.map((p) => p.description.adapterId).toSorted(),
      posts: names.filter((n) => !n.endsWith('.profile')).toSorted(),
      accounts: names.filter((n) => n.endsWith('.profile')).toSorted(),
      publicSources: all
        .filter(hasPublicSource)
        .map((p) => p.description.adapterId)
        .toSorted(),
    }
  }

  /**
   * The user-facing name of the platform a link is on, by its host; none
   * for a link no platform here takes.
   */
  nameOf(raw: string): string | undefined {
    let host: string
    try {
      host = new URL(raw).hostname.toLowerCase()
    } catch {
      return undefined
    }
    const description = this.#byHost.get(host)?.description
    return description && (description.displayName || description.adapterId)
  }

  all(): Platform[] {
    return [...this.#byId.values()]
  }

  byId(id: string): Platform {
    const platform = this.#byId.get(id)
    if (!platform) throw new AppError('unsupported', `unknown platform ${id}`)
    return platform
  }

  /** The platform for a URL and its resolved target. */
  resolve(raw: string): { platform: Platform; target: ResolveResponse } {
    let url: URL
    try {
      url = new URL(raw.trim())
    } catch {
      throw new AppError('invalid_target')
    }
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password
    )
      throw new AppError('invalid_target')
    const platform = this.#byHost.get(url.hostname.toLowerCase())
    if (!platform) throw new AppError('invalid_target')
    let target: ResolveResponse
    try {
      target = platform.resolve(raw)
    } catch (error) {
      if (isProviderFailure(error) && error.code === status.INVALID_ARGUMENT)
        throw new AppError('invalid_target')
      throw error
    }
    if (
      !URL.canParse(target.url) ||
      !target.platform ||
      !target.kind ||
      (!target.externalId && (!target.handle || !platform.identity)) ||
      // A platform that identifies handles keeps nothing under one.
      (platform.identity && target.externalId.startsWith('handle:'))
    )
      throw new Error('平台返回的链接无效')
    return { platform, target }
  }
}

export function provider(platform: Platform, id: string): Provider {
  const found = platform.description.providers.find((p) => p.id === id)
  if (!found) throw new AppError('unsupported')
  return found
}

/** Whether the platform can be captured from without an account. */
export function hasPublicSource(platform: Platform): boolean {
  return platform.description.providers.some(
    (p) => p.defaultProvider && p.authentication === 'none',
  )
}

/**
 * The default provider for an authentication mode. Asking for anonymous
 * capture on a platform that only works with an account is
 * `account_required`.
 */
export function defaultProvider(
  platform: Platform,
  authentication: 'none' | 'session',
): Provider {
  const providers = platform.description.providers
  const matches = providers.filter(
    (p) => p.defaultProvider && p.authentication === authentication,
  )
  if (matches.length > 1) throw new Error('ambiguous default provider')
  if (matches[0]) return matches[0]
  if (
    authentication === 'none' &&
    providers.some((p) => p.defaultProvider && p.authentication === 'session')
  )
    throw new AppError('account_required')
  throw new AppError('unsupported')
}
