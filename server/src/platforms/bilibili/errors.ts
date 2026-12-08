import { rateLimitedKey } from '../platform.ts'
import { Metadata, status } from '../rpc.ts'

export class ProviderError extends Error {
  metadata = new Metadata()
  code: status
  constructor(code: status, message: string) {
    super(message)
    this.code = code
  }
}

/** The video or account asked about is gone, as far as this answer says. */
export function gone(message: string): ProviderError {
  const error = new ProviderError(status.NOT_FOUND, message)
  error.metadata.set('source-state', 'deleted')
  return error
}

/**
 * Bilibili asks us to slow down. How long it lasts is the core's to say
 * (`limitEnd`: Bilibili names no end), recorded against the request.
 */
export function rateLimited(): ProviderError {
  const error = new ProviderError(
    status.RESOURCE_EXHAUSTED,
    'Bilibili 请求过于频繁，请稍后重试',
  )
  error.metadata.set(rateLimitedKey, '1')
  return error
}

/** Its risk control refused us again after fresh keys and identity. */
export const riskControl = () =>
  new ProviderError(status.UNAVAILABLE, 'Bilibili 风控校验失败，请稍后重试')

/**
 * What an HTTP status other than 200 says: never that something is gone,
 * which only the API's own code says.
 */
export function responseError(code: number): ProviderError {
  if (code === 412 || code === 429) return rateLimited()
  return new ProviderError(
    status.UNAVAILABLE,
    'Bilibili 暂时不可用，请稍后重试',
  )
}

/**
 * What an API's own `code` says, for a video (`view/detail`) or an
 * account (`card`); the risk-control codes are the client's to retry.
 */
export function apiError(
  code: number,
  subject: 'video' | 'profile',
): ProviderError {
  switch (code) {
    case -404:
    case -626:
    case 62_002:
      return gone(subject === 'video' ? '视频不存在或已删除' : '账号不存在')
    case 62_004:
      return new ProviderError(status.UNAVAILABLE, '视频审核中，请稍后再试')
    case 62_012:
      return new ProviderError(status.PERMISSION_DENIED, '视频仅 UP 主自己可见')
    case 87_007:
    case 87_008:
      return new ProviderError(status.PERMISSION_DENIED, '充电专属视频')
    case -10_403:
      return new ProviderError(
        status.PERMISSION_DENIED,
        '该视频在当前地区不可观看',
      )
    case -403:
      return new ProviderError(status.PERMISSION_DENIED, '无权访问')
    case -412:
    case -509:
    case -799:
      return rateLimited()
    default:
      return new ProviderError(status.UNAVAILABLE, 'Bilibili 返回了错误')
  }
}
