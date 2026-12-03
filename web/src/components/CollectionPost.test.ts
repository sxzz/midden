import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick } from 'vue'
import { asset, collection, entity } from '../testing/api'
import CollectionPost from './CollectionPost.vue'
import CollectionRow from './CollectionRow.vue'
import type { Asset, Collection, Entity } from '../api'
vi.mock('vue-router', async () => {
  const { resolve } = await import('../testing/router')
  return { useRouter: () => ({ push: vi.fn(), resolve }) }
})
const fixture = collection({
  id: 'fixture',
  url: 'https://example.test/post',
  text: '收藏正文',
  author_name: '测试作者',
  saved_at: '2026-09-29T00:00:00Z',
  observed_at: '2026-09-29T00:00:00Z',
  revision_id: 'r1',
  assets: [
    asset({
      id: 'm1',
      url: '/v1/assets/m1?inline=1',
      state: 'ready',
      mime: 'image/png',
      sensitive: true,
      alt_text: '测试图片',
    }),
  ],
})
let unmount = () => {}
type Mountable = Parameters<typeof createVaporApp>[0]
function mount(
  component: Mountable,
  collection: Collection,
  props: { showSensitive?: boolean; captured?: boolean } = {},
) {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(component, { collection, ...props })
  app.mount(el)
  unmount = () => app.unmount()
  return el
}
afterEach(() => {
  unmount()
  document.body.replaceChildren()
})
describe('Vapor collection rendering', () => {
  it.each([null, undefined, []])(
    'renders a detail with warnings=%s',
    (warnings) => {
      // An older server could leave warnings out or send null.
      const el = mount(CollectionPost, {
        ...fixture,
        warnings: warnings as string[],
      })
      expect(el.textContent).toContain('收藏正文')
      expect(el.textContent).toContain('测试作者')
      expect(el.textContent).not.toContain('内容不完整')
      expect(el.querySelector('.sensitive')).not.toBeNull()
    },
  )
  it('blurs sensitive media until the reader reveals it', async () => {
    const el = mount(CollectionPost, fixture)
    expect(el.textContent).toContain('收藏正文')
    expect(el.querySelector('img')).not.toBeNull()
    expect(el.querySelector('.blurred')).not.toBeNull()
    ;(el.querySelector('.sensitive') as HTMLButtonElement).click()
    await nextTick()
    expect(el.querySelector('.blurred')).toBeNull()
    expect(el.querySelector('img')?.getAttribute('src')).toBe(
      '/v1/assets/m1?inline=1',
    )
  })
  it('blurs sensitive thumbnails in a collection row', () => {
    const el = mount(CollectionRow, fixture)
    expect(el.textContent).toContain('测试作者')
    expect(el.querySelector('img')).not.toBeNull()
    expect(el.querySelector('.blurred')).not.toBeNull()
    expect(el.querySelector('.group-veil')?.getAttribute('aria-label')).toBe(
      '敏感内容，点按显示',
    )
  })
  it('shows a row thumbnail for ordinary media', () => {
    const el = mount(CollectionRow, {
      ...fixture,
      assets: [
        asset({
          id: 'm2',
          url: '/v1/assets/m2?inline=1',
          state: 'ready',
          mime: 'image/png',
          sensitive: false,
        }),
      ],
    })
    expect(el.querySelector('img')?.getAttribute('src')).toBe(
      '/v1/assets/m2?inline=1',
    )
    // The thumbnail is the summary; a row no longer counts the media in words.
    expect(el.textContent).not.toContain('1 张图片')
  })
  it('counts media the platform no longer serves instead of showing tiles', () => {
    const gone = (id: string, reason?: string) =>
      asset({
        id,
        state: 'unavailable',
        sensitive: false,
        ...(reason === undefined ? {} : { unavailable_reason: reason }),
      })
    const post = {
      ...fixture,
      assets: [fixture.assets[0]!, gone('g1', 'Deleted'), gone('g2', '')],
    }
    const detail = mount(CollectionPost, post)
    // One tile for the saved image; the others only as a line, with why.
    expect(detail.querySelectorAll('img')).toHaveLength(1)
    expect(detail.querySelector('.unavailable-media')?.textContent).toBe(
      '有2个不可用的媒体（已删除）',
    )
    expect(detail.textContent).not.toContain('媒体无法打开')
    unmount()
    const row = mount(CollectionRow, post)
    expect(row.querySelectorAll('img')).toHaveLength(1)
    expect(row.querySelector('.unavailable-media')?.textContent).toBe(
      '有2个不可用的媒体',
    )
  })
  it("keeps storage states out of the reader's way", () => {
    const el = mount(CollectionPost, {
      ...fixture,
      assets: [
        asset({
          id: 'm3',
          url: '/v1/assets/m3?inline=1',
          state: 'failed',
          sensitive: false,
          error: 'download: 502',
        }),
      ],
      warnings: ['部分资源类型不支持或资源数量超过限制'],
    })
    expect(el.textContent).toContain('媒体保存失败')
    expect(el.textContent).not.toContain('failed')
    expect(el.textContent).not.toContain('502')
    expect(el.textContent).toContain('部分资源类型不支持或资源数量超过限制')
  })
  it('records the post under the body, media and warnings', () => {
    const el = mount(CollectionPost, {
      ...fixture,
      published_at: '2026-09-28T10:00:00Z',
      warnings: ['部分资源类型不支持或资源数量超过限制'],
      graph: {
        root: 'p',
        relations: [{ source: 'p', target: 'u', type: 'authored_by' }],
        entities: [
          entity({
            key: 'p',
            type: 'x.post',
            data: {
              published_at: '2026-09-28T10:00:00Z',
              replies: 0,
              reposts: 12,
              likes: 3456,
            },
          }),
          entity({
            key: 'u',
            type: 'x.profile',
            data: {
              username: 'handle',
              metadata: { followers: 1234, likes: 56 },
            },
          }),
        ],
      },
    })
    const record = el.querySelector('.record')!
    const precedes = (selector: string) =>
      !!(
        el.querySelector(selector)!.compareDocumentPosition(record) &
        Node.DOCUMENT_POSITION_FOLLOWING
      )
    expect(precedes('.body')).toBe(true)
    expect(precedes('.media')).toBe(true)
    expect(precedes('.warning')).toBe(true)
    expect(record.querySelector('time')?.getAttribute('datetime')).toBe(
      '2026-09-28T10:00:00Z',
    )
    const stats = record.querySelector('.stats')!
    expect(stats.getAttribute('aria-label')).toBe('动态统计')
    expect(
      [...stats.querySelectorAll('.stat')].map((s) => s.textContent),
    ).toEqual(['回复0', '转发12', '点赞3,456'])
    // The header signs the post; the account's own counts stay on its profile.
    expect(el.textContent).toContain('@handle')
    expect(el.textContent).not.toContain('1,234')
  })
  it('links the author identity to a saved profile and places storage in the record', () => {
    const el = mount(CollectionPost, {
      ...fixture,
      assets: [],
      storage_bytes: 1024,
      graph: {
        root: 'post',
        relations: [{ source: 'post', target: 'author', type: 'authored_by' }],
        entities: [
          entity({ key: 'post', type: 'x.post', data: {} }),
          entity({
            key: 'author',
            type: 'x.profile',
            saved_collection_id: 'saved-profile',
            data: { username: 'handle' },
          }),
        ],
      },
    })
    const link = el.querySelector<HTMLAnchorElement>('.profile-link')!
    expect(link.getAttribute('href')).toBe('/collection/saved-profile')
    expect(link.textContent).toContain('测试作者')
    expect(link.textContent).toContain('@handle')
    expect(el.querySelector('.record')?.textContent).toContain('占用')
    expect(el.querySelector('.record')?.textContent).toContain('1.0 KB')
    expect(el.querySelector('.author')?.textContent).not.toContain('占用')
  })
  it("marks the author's handle with its platform, or the name where no handle shows", () => {
    const author = (type: string, data: Entity['data']) =>
      collection({
        ...fixture,
        assets: [],
        graph: {
          root: 'post',
          relations: [
            { source: 'post', target: 'author', type: 'authored_by' },
          ],
          entities: [
            entity({ key: 'post', type: type.replace('profile', 'post') }),
            entity({ key: 'author', type, data }),
          ],
        },
      })
    const platformOf = (el: Element | null | undefined) =>
      el?.querySelector('[role="img"]')?.getAttribute('aria-label')
    for (const component of [CollectionPost, CollectionRow]) {
      // The logo follows the handle, named for a screen reader.
      let el = mount(
        component,
        author('x.profile', { name: '合成作者', username: 'handle' }),
      )
      const handle = el.querySelector('.handle')
      expect(handle?.textContent).toBe('@handle')
      expect(handle?.lastElementChild?.getAttribute('aria-label')).toBe('X')
      expect(handle?.lastElementChild?.getAttribute('title')).toBe('X')
      unmount()
      unmount = () => {}
      // A channel without a handle has it after its name.
      el = mount(component, author('telegram.profile', { name: '合成频道' }))
      expect(el.querySelector('.handle')).toBeNull()
      expect(
        platformOf(el.querySelector('.name')?.closest('.author, .head')),
      ).toBe('Telegram')
      unmount()
      unmount = () => {}
    }
  })
  it("gives a profile a line with its platform's logo and its handle, linking to it there", () => {
    const el = mount(
      CollectionPost,
      collection({
        ...fixture,
        assets: [],
        graph: {
          root: 'channel',
          relations: [],
          entities: [
            entity({
              key: 'channel',
              type: 'telegram.profile',
              data: { name: '合成频道', username: 'synthetic_channel' },
            }),
          ],
        },
      }),
    )
    const line = [...el.querySelectorAll('header a')].find((a) =>
      a.textContent?.includes('@synthetic_channel'),
    )!
    // The logo and the handle, no words for the kind of account.
    expect(line.textContent).toBe('@synthetic_channel↗')
    expect(line.getAttribute('href')).toBe('https://t.me/synthetic_channel')
    // The logo names the platform for a screen reader.
    expect(line.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(
      'Telegram',
    )
    expect(el.querySelector('.handle')).toBeNull()
  })
  it('lists the last capture right after the save date, unless a sidebar has the facts', () => {
    const post = (props: Record<string, unknown>) => {
      const el = document.createElement('div')
      document.body.append(el)
      const app = createVaporApp(CollectionPost, {
        collection: {
          ...fixture,
          assets: [],
          published_at: '2026-09-01T00:00:00Z',
        },
        lastCaptured: '2026-11-30T03:29:00Z',
        ...props,
      })
      app.mount(el)
      unmount = () => app.unmount()
      return el
    }
    let el = post({})
    const details = [...el.querySelectorAll('.record .detail')]
    const labels = details.map((d) => d.querySelector('.label')?.textContent)
    expect(labels.indexOf('最后抓取')).toBe(labels.indexOf('保存于') + 1)
    expect(
      details[labels.indexOf('最后抓取')]!.querySelector('time')?.dateTime,
    ).toBe('2026-11-30T03:29:00Z')
    unmount()
    el = post({ factsAside: true })
    expect(el.textContent).not.toContain('最后抓取')
    unmount()
    // Without the time, nothing is guessed from the shown revision.
    el = post({ lastCaptured: undefined })
    expect(el.textContent).not.toContain('最后抓取')
  })
  it('reads the author as last seen, or as captured when the page asks', () => {
    const post = (current: Entity['current'], captured?: boolean) =>
      mount(
        CollectionPost,
        {
          ...fixture,
          assets: [],
          graph: {
            root: 'post',
            relations: [
              { source: 'post', target: 'author', type: 'authored_by' },
            ],
            entities: [
              entity({ key: 'post', type: 'x.post', data: {} }),
              entity({
                key: 'author',
                type: 'x.profile',
                data: { name: '旧名字', metadata: { followers: 1 } },
                current,
              }),
            ],
          },
        },
        { captured },
      )
    const verified = {
      id: 'v2',
      data: {
        name: '旧名字',
        metadata: { verification: { verified: true, type: 'government' } },
      },
    }
    let el = post(verified)
    expect(
      el.querySelector('.author .government[aria-label="已认证"]'),
    ).not.toBeNull()
    unmount()
    el = post(verified, true)
    expect(el.querySelector('[aria-label="已认证"]')).toBeNull()
    unmount()
    el = post({ id: 'v2', data: { name: '新名字' } })
    expect(el.querySelector('.author .name')?.textContent).toBe('新名字')
    unmount()
    el = post({ id: 'v2', data: { name: '新名字' } }, true)
    expect(el.querySelector('.author .name')?.textContent).toBe('旧名字')
    // The switch is the page's, in its menu, not on the card.
    expect(el.textContent).not.toContain('抓取时资料')
  })
  it('does not invent a profile link when no profile was saved', () => {
    const el = mount(CollectionPost, fixture)
    expect(el.querySelector('.profile-link')).toBeNull()
  })
  it('renders unknown entities without executing markup', () => {
    const el = mount(CollectionPost, {
      ...fixture,
      assets: [],
      text: '<script>alert(1)</script>',
      graph: {
        root: 'root',
        relations: [],
        entities: [entity({ key: 'root', type: 'notes.article', data: {} })],
      },
    })
    expect(el.querySelector('script')).toBeNull()
    expect(el.textContent).toContain('<script>alert(1)</script>')
  })
  describe('a profile banner', () => {
    const banner = (fields: Partial<Asset> = {}) =>
      asset({
        id: 'banner',
        purpose: 'banner',
        position: 1,
        url: '/media/banner',
        thumbnail_url: '/media/banner-600x200',
        mime: 'image/jpeg',
        width: 600,
        height: 200,
        ...fields,
      })
    const profile = (
      type: string,
      assets: Asset[],
      props: { showSensitive?: boolean } = {},
    ) =>
      mount(
        CollectionPost,
        {
          ...fixture,
          assets: [],
          graph: {
            root: 'root',
            relations: [],
            entities: [
              entity({
                key: 'root',
                type,
                data: { name: '山野记录', metadata: { description: '简介' } },
                assets: [
                  asset({ id: 'avatar', purpose: 'avatar', url: '/media/a' }),
                  ...assets,
                ],
              }),
            ],
          },
        },
        props,
      )
    it('shows the thumbnail in a 3:1 box above the avatar and name', () => {
      const el = profile('x.profile', [banner()])
      const cover = el.querySelector('.cover')!
      expect(cover.querySelector('img')?.getAttribute('src')).toBe(
        '/media/banner-600x200',
      )
      // The banner comes first, and the saved one opens in the viewer.
      expect(el.querySelector('article')?.firstElementChild).toBe(cover)
      expect(cover.querySelector('button')?.getAttribute('aria-label')).toBe(
        '查看山野记录的主页封面',
      )
      expect(el.querySelector('article.with-cover')).not.toBeNull()
    })
    it("falls back to the platform's own address, which does not open", () => {
      const el = profile('x.profile', [
        banner({
          state: 'failed',
          url: undefined,
          thumbnail_url: undefined,
          remote_url: 'https://pbs.twimg.com/profile_banners/7/1/1500x500',
        }),
      ])
      expect(el.querySelector('.cover img')?.getAttribute('src')).toBe(
        'https://pbs.twimg.com/profile_banners/7/1/1500x500',
      )
      expect(el.querySelector('.cover button')).toBeNull()
    })
    it('collapses without a banner', () => {
      const el = profile('x.profile', [])
      expect(el.querySelector('.cover')).toBeNull()
      expect(el.querySelector('article.with-cover')).toBeNull()
      expect(el.textContent).toContain('山野记录')
    })
    it('shows a removed banner as removed, never as the banner itself', () => {
      const el = profile('x.profile', [
        banner({ state: 'removed', url: undefined }),
      ])
      // Its kept thumbnail, under the removed badge, opening nothing.
      expect(el.querySelector('.cover-kept')?.textContent).toContain('已移除')
      expect(el.querySelector('.cover-button')).toBeNull()
    })
    it('leaves a sensitive banner out until sensitive media is shown', () => {
      const sensitive = banner({ sensitive: true })
      let el = profile('x.profile', [sensitive])
      expect(el.querySelector('.cover')).toBeNull()
      unmount()
      el = profile('x.profile', [sensitive], { showSensitive: true })
      expect(el.querySelector('.cover img')).not.toBeNull()
    })
    it('is only for a profile, and Instagram has none to show', () => {
      expect(
        profile('instagram.profile', []).querySelector('.cover'),
      ).toBeNull()
      unmount()
      // A banner on a post's author belongs to the profile page, not the post.
      const el = mount(CollectionPost, {
        ...fixture,
        assets: [],
        graph: {
          root: 'post',
          relations: [
            { source: 'post', target: 'author', type: 'authored_by' },
          ],
          entities: [
            entity({ key: 'post', type: 'x.post' }),
            entity({
              key: 'author',
              type: 'x.profile',
              assets: [banner()],
            }),
          ],
        },
      })
      expect(el.querySelector('.cover')).toBeNull()
    })
  })
})

describe('lang attributes', () => {
  // A Japanese post by an account whose bio is in Chinese, quoting a saved
  // English post.
  const post = collection({
    ...fixture,
    assets: [],
    text: '今日は猫の日です',
    lang: 'ja',
    graph: {
      root: 'post',
      relations: [
        { source: 'post', target: 'author', type: 'authored_by' },
        { source: 'post', target: 'quote', type: 'quoted' },
      ],
      entities: [
        entity({ key: 'post', type: 'x.post', data: {} }),
        entity({
          key: 'author',
          type: 'x.profile',
          data: { name: '小明', username: 'ming' },
          saved_collection_id: 'author-saved',
          saved_lang: 'zh-Hans',
        }),
        entity({
          key: 'quote',
          type: 'x.post',
          external_id: '9',
          data: { text: 'The cat sat on the mat' },
          saved_collection_id: 'quote-saved',
          saved_lang: 'en',
        }),
      ],
    },
  })
  it('marks the text, the author and a quoted post with their languages', () => {
    let el = mount(CollectionPost, post)
    expect(el.querySelector('.body')?.getAttribute('lang')).toBe('ja')
    expect(el.querySelector('.name')?.getAttribute('lang')).toBe('zh-Hans')
    expect(el.querySelector('.quote .text')?.getAttribute('lang')).toBe('en')
    unmount()
    el = mount(CollectionRow, post)
    expect(el.querySelector('.preview')?.getAttribute('lang')).toBe('ja')
    expect(el.querySelector('.name')?.getAttribute('lang')).toBe('zh-Hans')
  })
  it('leaves the attribute out where the language is unknown', () => {
    const el = mount(CollectionPost, {
      ...fixture,
      graph: {
        root: 'post',
        relations: [{ source: 'post', target: 'author', type: 'authored_by' }],
        entities: [
          entity({ key: 'post', type: 'x.post', data: {} }),
          entity({ key: 'author', type: 'x.profile', data: { name: '某人' } }),
        ],
      },
    })
    expect(el.querySelector('.body')).not.toBeNull()
    expect(el.querySelector('[lang]')).toBeNull()
  })
  it("gives a profile's name and bio the bio's language", () => {
    const el = mount(CollectionPost, {
      ...fixture,
      lang: 'zh-Hant',
      graph: {
        root: 'p',
        relations: [],
        entities: [
          entity({
            key: 'p',
            type: 'x.profile',
            data: {
              name: '小美',
              username: 'mei',
              metadata: { description: '台灣插畫家' },
            },
          }),
        ],
      },
    })
    expect(el.querySelector('.body')?.getAttribute('lang')).toBe('zh-Hant')
    expect(el.querySelector('.name')?.getAttribute('lang')).toBe('zh-Hant')
  })
})
