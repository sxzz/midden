import { createHash } from 'node:crypto'

// WBI signing of Bilibili's `wbi/` endpoints (bilibili-API-collect,
// `docs/misc/sign/wbi`): a mixin key taken from the two keys `nav` names,
// and `w_rid`, the MD5 of the sorted query and that key.

const MIXIN = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61,
  26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
  20, 34, 44, 52,
]

/** The key `nav`'s image addresses name: their file names. */
export function keyOf(url: unknown): string | undefined {
  if (typeof url !== 'string') return
  const name = /\/(\w+)\.\w+$/.exec(url)?.[1]
  return name && name.length >= 32 ? name : undefined
}

export function mixinKey(img: string, sub: string): string {
  const raw = img + sub
  return MIXIN.map((i) => raw[i] ?? '')
    .join('')
    .slice(0, 32)
}

/** The query, signed at `seconds` (`wts`), as the endpoint expects it. */
export function signQuery(
  params: Record<string, string | number>,
  mixin: string,
  seconds: number,
): string {
  const entries = Object.entries({ ...params, wts: seconds })
    .map(([key, value]) => [key, String(value).replaceAll(/[!'()*]/g, '')])
    .toSorted(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0))
  const query = entries
    .map(([k, v]) => `${encodeURIComponent(k!)}=${encodeURIComponent(v!)}`)
    .join('&')
  const rid = createHash('md5')
    .update(query + mixin)
    .digest('hex')
  return `${query}&w_rid=${rid}`
}
