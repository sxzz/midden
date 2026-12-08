/**
 * Errors with a meaning callers act on. `kind` decides the HTTP status and
 * whether a background job retries.
 */
export type ErrorKind =
  | 'invalid_target'
  | 'not_found'
  | 'unsupported'
  | 'conflict'
  | 'account_required'
  | 'connection'
  | 'invalid_credential'
  | 'unverified_account'
  | 'invalid_account'
  | 'invalid_annotation'
  | 'invalid_filter'
  | 'invalid_folder'
  | 'invalid_tag'
  | 'invalid_slug'
  | 'invalid_cursor'
  | 'invalid_request'
  | 'no_more_pages'
  | 'collection_stopped'
  | 'dev_only'
  | 'forbidden'

const messages: Record<ErrorKind, string> = {
  invalid_target: '不支持的链接',
  not_found: '内容不存在或已删除',
  unsupported: '平台不支持此操作',
  conflict: '与之前的请求冲突，请刷新后重试',
  account_required: '此平台需要账号，请先在采集账号中添加账号',
  connection: '账号不可用，请在采集账号中选择可用账号或重新授权',
  invalid_credential: '凭据无效或已过期',
  unverified_account: '账号验证失败',
  invalid_account: '账号请求无效',
  invalid_annotation: '备注最多 10000 字，标签名最多 64 字，标签最多 100 个',
  invalid_filter: '筛选条件无效',
  invalid_folder: '收藏夹名称不能为空，最多 64 字',
  invalid_tag: '标签名不能为空，最多 64 字',
  invalid_slug:
    '自定义链接只能用文字（任何语言）、数字、表情和单个 -，2 到 64 个字符（一个表情也可以），不能以 - 开头或结尾',
  invalid_cursor: '翻页位置无效，请刷新后重试',
  invalid_request: '请求无效',
  no_more_pages: '没有更多动态了',
  collection_stopped: '采集已中止',
  dev_only: '只在开发模式中可用',
  forbidden: '没有权限进行此操作',
}

export class AppError extends Error {
  override name = 'AppError'
  readonly kind: ErrorKind
  constructor(kind: ErrorKind, message = messages[kind]) {
    super(message)
    this.kind = kind
  }
}

/** Whether the error says only what its kind says by default. */
export const hasDefaultMessage = (error: AppError) =>
  error.message === messages[error.kind]

export function isAppError(
  error: unknown,
  kind?: ErrorKind,
): error is AppError {
  return (
    error instanceof AppError && (kind === undefined || error.kind === kind)
  )
}
