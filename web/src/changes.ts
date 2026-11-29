import { shortDay } from './time'
import type { Asset, ProfileChanges, ProfileFieldChange } from './api'

export type PinnedPost = Extract<
  ProfileFieldChange,
  { field: 'pinned' }
>['after'][number]

/** A changed text field: absent before when it was added, after when cleared. */
export interface TextLine {
  kind: 'text'
  key: string
  label: string
  before?: string
  after?: string
}
/** A changed image, shown small: round for an avatar, wide for a banner. */
export interface ImageLine {
  kind: 'image'
  key: string
  label: string
  shape: 'round' | 'wide'
  before?: Asset
  after?: Asset
}
/** Protection turned on or off, said in words. */
export interface FlagLine {
  kind: 'flag'
  key: string
  label: string
  locked: boolean
}
/** The posts pinned before and after, in the order listed. */
export interface PostsLine {
  kind: 'posts'
  key: string
  label: string
  before: PinnedPost[]
  after: PinnedPost[]
}
export type ChangeLine = TextLine | ImageLine | FlagLine | PostsLine

export interface ChangeEntry {
  id: string
  initial?: boolean
  /** The capture's time, shown as its clock under the day's heading. */
  datetime: string
  lines: ChangeLine[]
}
export interface ChangeDay {
  label: string
  entries: ChangeEntry[]
}

const labels: Record<
  Exclude<ProfileFieldChange['field'], 'protected' | 'state' | 'verification'>,
  string
> = {
  name: '昵称',
  username: '用户名',
  bio: '简介',
  avatar: '头像',
  // As the capture records name the image.
  banner: '主页封面',
  pinned: '置顶帖子',
}

/**
 * How the account's state reads on the day it began or ended: suspended
 * (封禁) and lifted (解封), or gone (已不存在) and back (恢复).
 */
export function stateLabel(
  state: 'deleted' | 'suspended',
  ended: boolean,
  at: Date,
  now = new Date(),
): string {
  // The entry shows its own time; the line names the day.
  const day = shortDay(at, now)
  if (state === 'suspended') return ended ? `${day}解封` : `${day}起账号被封禁`
  return ended ? `${day}账号恢复` : `${day}起账号已不存在`
}

/**
 * A field change in the words and shape the page shows it in; `at` is when
 * it was seen, which a state's line names.
 */
export function changeLine(
  change: ProfileFieldChange,
  at = new Date(),
  now = new Date(),
): ChangeLine {
  if (change.field === 'verification') {
    const label = (value: typeof change.after) =>
      value === false
        ? '未认证'
        : {
            individual: '已认证',
            organization: '机构认证',
            government: '政府认证',
          }[value]
    return {
      kind: 'text',
      key: change.field,
      label: '认证',
      ...(change.before !== undefined && { before: label(change.before) }),
      after: label(change.after),
    }
  }
  if (change.field === 'state')
    return {
      kind: 'flag',
      key: `state-${change.ended ? 'ended' : 'since'}`,
      label: stateLabel(change.state, change.ended, at, now),
      locked: false,
    }
  if (change.field === 'protected')
    return {
      kind: 'flag',
      key: change.field,
      label:
        change.before === undefined
          ? change.after
            ? '受保护'
            : '公开'
          : change.after
            ? '设为受保护'
            : '取消受保护',
      locked: change.after,
    }
  if (change.field === 'pinned')
    return {
      kind: 'posts',
      key: change.field,
      label: labels[change.field],
      before: change.before,
      after: change.after,
    }
  if (change.field === 'avatar' || change.field === 'banner')
    return {
      kind: 'image',
      key: change.field,
      label: labels[change.field],
      shape: change.field === 'avatar' ? 'round' : 'wide',
      ...(change.before ? { before: change.before } : {}),
      ...(change.after ? { after: change.after } : {}),
    }
  // Handles read as the platform writes them.
  const prefix = change.field === 'username' ? '@' : ''
  const { before, after } = change
  return {
    kind: 'text',
    key: change.field,
    label: labels[change.field],
    ...(before ? { before: prefix + before } : {}),
    ...(after ? { after: prefix + after } : {}),
  }
}

/** What happened to a field that had or gained no value. */
export function lineNote(line: TextLine | ImageLine | PostsLine): string {
  if (line.kind === 'posts') {
    if (!line.before.length) return '新增'
    return line.after.length ? '' : '取消置顶'
  }
  if (!line.before) return '新增'
  if (!line.after) return line.kind === 'text' ? '清空' : '移除'
  return ''
}

const SCHEME = /^https:\/\/(?:www\.)?/

/**
 * How a pinned post reads: its saved text, else its address on the
 * platform without the scheme, else its id.
 */
export function postLabel(post: PinnedPost): string {
  if (post.text) return post.text
  if (post.url) return post.url.replace(SCHEME, '')
  return post.id
}

/**
 * The changes as the page lists them: newest first, under a heading per day
 * in local time. An entry without a readable time is left out rather than
 * filed under a wrong day.
 */
export function changeDays(
  changes: ProfileChanges | undefined,
  now = new Date(),
): ChangeDay[] {
  const days: ChangeDay[] = []
  for (const item of changes?.items ?? []) {
    const at = new Date(item.observed_at)
    if (!Number.isFinite(at.getTime()) || !item.fields.length) continue
    const label = shortDay(at, now)
    const entry: ChangeEntry = {
      id: item.id,
      ...(item.initial && { initial: true }),
      datetime: item.observed_at,
      lines: item.fields.map((field) => changeLine(field, at, now)),
    }
    const last = days.at(-1)
    if (last?.label === label) last.entries.push(entry)
    else days.push({ label, entries: [entry] })
  }
  return days
}
