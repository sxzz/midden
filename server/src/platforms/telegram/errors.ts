import { rateLimitedKey } from '../platform.ts'
import { Metadata, status } from '../rpc.ts'

/** A failure of Telegram capture, with the status the core classifies. */
export class ProviderError extends Error {
  metadata = new Metadata()
  code: status
  constructor(code: status, message: string) {
    super(message)
    this.code = code
  }
}

/** The longest a wait is passed on as; Telegram's go up to a day. */
const MAX_WAIT = 86_400

/** Telegram told the account to wait (`FLOOD_WAIT_X`): a rate limit. */
export function floodWait(seconds: number): ProviderError {
  const error = new ProviderError(
    status.RESOURCE_EXHAUSTED,
    'Telegram 请求过于频繁，请稍后重试',
  )
  error.metadata.set(rateLimitedKey, '1')
  error.metadata.set(
    'retry-after',
    String(Math.min(Math.max(Math.ceil(seconds), 1), MAX_WAIT)),
  )
  return error
}

/** The post or channel is gone on Telegram: the core confirms it. */
export function gone(message: string): ProviderError {
  const error = new ProviderError(status.NOT_FOUND, message)
  error.metadata.set('source-state', 'deleted')
  return error
}

export const NEEDS_ACCOUNT =
  'Telegram 需要采集账号，请在采集账号中添加 Telegram 账号后重试'

/**
 * What an MTProto error means, by its name (`CHANNEL_PRIVATE`,
 * `FLOOD_WAIT_30`), as `mtproto.ts` reports it: `message` is the RPC error's
 * name, `seconds` the wait a flood error names. Anything else is a failure
 * for now.
 */
export function rpcError(error: {
  message: string
  seconds?: number
}): ProviderError {
  const name = error.message
  if (/^(?:FLOOD_WAIT|FLOOD_PREMIUM_WAIT|SLOWMODE_WAIT)/.test(name))
    return floodWait(error.seconds ?? Number(/\d+$/.exec(name)?.[0] ?? 0))
  if (
    /^(?:AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|USER_DEACTIVATED_BAN|AUTH_KEY_DUPLICATED)$/.test(
      name,
    )
  )
    return new ProviderError(
      status.UNAUTHENTICATED,
      'Telegram 登录已失效，请重新添加账号',
    )
  if (/^(?:API_ID_INVALID|API_ID_PUBLISHED_FLOOD)$/.test(name))
    return new ProviderError(
      status.FAILED_PRECONDITION,
      'Telegram 不接受这个 api_id 或 api_hash，请在「设置 → Telegram」检查',
    )
  if (/^(?:CHANNEL_PRIVATE|CHANNEL_INVALID|CHAT_ADMIN_REQUIRED)$/.test(name))
    return new ProviderError(
      status.PERMISSION_DENIED,
      '这是私有频道，采集账号需要先加入',
    )
  if (name === 'CHANNEL_BANNED' || name === 'USER_BANNED_IN_CHANNEL')
    return new ProviderError(
      status.PERMISSION_DENIED,
      '采集账号无权查看这个频道',
    )
  if (/^(?:USERNAME_NOT_OCCUPIED|USERNAME_INVALID)$/.test(name))
    return new ProviderError(status.NOT_FOUND, '没有使用这个用户名的频道')
  if (/^(?:MSG_ID_INVALID|MESSAGE_ID_INVALID)$/.test(name))
    return gone('原帖已删除')
  if (/^(?:FILE_REFERENCE_|FILE_ID_INVALID|LOCATION_INVALID)/.test(name))
    return new ProviderError(status.UNAVAILABLE, 'Telegram 文件暂时无法读取')
  // A data centre that did not answer in time: `TIMEOUT`, or `Timeout`
  // (code 503) for a file.
  if (/^timeout$/i.test(name) || /^(?:RPC_CALL_FAIL|RPC_MCGET_FAIL)/.test(name))
    return new ProviderError(status.UNAVAILABLE, 'Telegram 暂时不可用')
  // Telegram's own name for it says what went wrong, and nothing private.
  return new ProviderError(
    status.UNAVAILABLE,
    /^[A-Z][A-Z0-9_]{0,63}$/.test(name)
      ? `Telegram 请求失败（${name}）`
      : 'Telegram 请求失败',
  )
}
