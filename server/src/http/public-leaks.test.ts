// What a share's visitor reads with the query language and the query box
// (docs/design/multi-user.md §5 for viewers; a visitor sees less): over an
// archive whose tags, notes, private folders, another share, a capture
// account and items outside the share carry unique strings, no public list,
// count or completion answers with any of them, nor with anything outside
// the share; what reaches beyond the share is refused by the query alone,
// so the answer for a tag, a folder or an id that exists is the answer for
// one that does not.
import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, test } from 'vitest'
import { addAccount } from '#accounts/accounts.ts'
import { updateAnnotation } from '#library/annotations.ts'
import { createFolder } from '#library/folders.ts'
import { createShare } from '#library/shares.ts'
import { agentFixture, type AgentFixture } from '#testing/agent.ts'
import { countedFolders } from '#testing/library.ts'
import { adminId } from '#users/users.ts'
import { createApi } from './app.ts'

const WEB = 'https://midden.test/'
const MISSING = '0193a0b0-0000-7000-8000-000000000000'

let fixture: AgentFixture | undefined
afterEach(async () => {
  await fixture?.ctx.queue.stop()
  fixture = undefined
})

/**
 * The agent fixture's archive (alice wrote p1 and p2, which quotes p1; bob
 * wrote p3 and p4) shared as a folder of alice's posts, and alice's profile
 * shared alone; besides, what only the admin may see: a tag and a note on
 * p1, inside the share, a private folder, another shared folder (bob's), a
 * capture account; and bob's posts, outside the share.
 */
async function canaries() {
  fixture = await agentFixture()
  const { ctx, ids } = fixture
  const db = ctx.db
  const tag = 'CANARY-TAG-c1d2'
  const note = 'CANARY-NOTE-e3f4'
  updateAnnotation(db, adminId(db), ids.p1!, { tagNames: [tag], note })
  updateAnnotation(db, adminId(db), ids['7']!, {
    tagNames: [tag],
    note: `${note} 2`,
  })
  const secret = createFolder(db, adminId(db), {
    name: 'CANARY-FOLDER-a5b6',
    query: `tag:"${tag}"`,
  })
  const other = createFolder(db, adminId(db), {
    name: 'CANARY-OTHER-SHARE',
    query: 'from:@bob',
  })
  createShare(db, { target: 'folder', id: other.id })
  const shared = createFolder(db, adminId(db), {
    name: 'Alice',
    query: `from:@alice OR folder:"CANARY-FOLDER-a5b6" OR tag:"${tag}"`,
  })
  const slug = createShare(db, { target: 'folder', id: shared.id }).slug
  const profile = createShare(db, { target: 'collection', id: ids['7']! }).slug
  const account = await addAccount(ctx, 'fake', {
    credential: Buffer.from('alice'),
    name: 'CANARY-ACCOUNT-g7h8',
  })
  await countedFolders(db)
  const all = (sql: string) =>
    db.$client
      .prepare(sql)
      .all()
      .map((row) => row.id as string)
  const hidden = {
    strings: [
      tag,
      note,
      'CANARY-FOLDER-a5b6',
      'CANARY-OTHER-SHARE',
      'CANARY-ACCOUNT-g7h8',
      // Bob's posts, outside the share.
      'A dog day',
    ],
    ids: [
      ...all('SELECT id FROM tags'),
      secret.id,
      other.id,
      shared.id,
      account.id,
      ids.p3!,
      ids.p4!,
      ids['8']!,
    ],
  }
  const api = createApi({ ctx, webAppUrl: WEB })
  const read = async (path: string) => {
    const response = await api.request(path)
    const text = await response.text()
    return { status: response.status, text, body: JSON.parse(text) as unknown }
  }
  return {
    ...fixture,
    db,
    tag,
    note,
    secret,
    other,
    shared,
    slug,
    profile,
    hidden,
    read,
  }
}

type World = Awaited<ReturnType<typeof canaries>>

/** Whatever of the hidden an answer gives away. */
function leaks(w: World, text: string): string[] {
  return [...w.hidden.strings, ...w.hidden.ids].filter((s) => text.includes(s))
}

const q = (query: string) => `q=${encodeURIComponent(query)}`
const idsOf = (body: unknown) =>
  (body as { items: { id: string }[] }).items.map((item) => item.id).toSorted()

describe('what a share’s visitor reads with the query language', () => {
  test('no list, count or completion answers with a tag, a note, a folder, a capture account or what is outside the share', async () => {
    const w = await canaries()
    const { ids } = w
    const list = `/public/${w.slug}/collections`
    const scope = idsOf((await w.read(list)).body)
    // The folder's own query names the tag and the private folder: what it
    // selects through them is the share's, and stays inside it.
    expect(scope).toEqual(expect.arrayContaining([ids.p1, ids.p2]))
    for (const out of [ids.p3, ids.p4, ids['8']])
      expect(scope).not.toContain(out)

    const queries = [
      '',
      'cat',
      'dog',
      '猫猫',
      '"A dog day"',
      `"${w.note}"`,
      'from:@alice',
      'from:@bob',
      'from:fake/fake.profile/8',
      'mentions:@bob',
      'quotes:@alice',
      'quotes:@bob',
      'reposts:@bob',
      '-has:video',
      'has:image OR has:video',
      '(is:original OR is:quote)',
      'is:quote',
      '-is:quote',
      '-is:original -has:media',
      'lang:en',
      'lang:zh-Hans',
      '#cat',
      'domain:fake.test',
      'has:link',
      'protected:no',
      'sensitive:yes',
      'state:deleted',
      'since:2000-01-01',
      'until:2100-01-01',
      'within:30d',
      'type:profile',
      'platform:fake',
      '-cat',
    ]
    const params = [
      '',
      'post_type=post,quote',
      'post_type=quote',
      'media_type=image,video,text',
      'tz=Asia%2FTokyo',
      'sort=relevance',
    ]
    let checked = 0
    for (const query of queries)
      for (const extra of params) {
        const search = [query ? q(query) : '', extra].filter(Boolean).join('&')
        for (const path of [list, `${list}/count`]) {
          const route = `${path}?${search}`
          const { status, text, body } = await w.read(route)
          expect([route, status]).toEqual([route, 200])
          expect([route, leaks(w, text)]).toEqual([route, []])
          if (path === list)
            for (const id of idsOf(body))
              expect([route, scope.includes(id)]).toEqual([route, true])
          checked++
        }
      }
    expect(checked).toBeGreaterThan(300)

    // Counts are of what the share holds, as its list shows.
    for (const query of ['', '-is:quote', 'dog', 'from:@bob', '-has:video']) {
      const listed = idsOf((await w.read(`${list}?${q(query)}`)).body)
      const { count } = (await w.read(`${list}/count?${q(query)}`)).body as {
        count: number
      }
      expect([query, count]).toEqual([query, listed.length])
    }
    expect(idsOf((await w.read(`${list}?${q('dog')}`)).body)).toEqual([])

    // Completions come from the share alone; tags and folders never.
    for (const kind of ['tag', 'folder', 'handle', 'hashtag', 'domain'])
      for (const prefix of ['', 'C', 'CANARY', 'a', 'b', '@b', 'f', '猫'])
        for (const at of [w.slug, w.profile]) {
          const related = at === w.profile ? `&related_to=${ids['7']}` : ''
          const route = `/public/${at}/query/suggest?kind=${kind}&prefix=${encodeURIComponent(prefix)}${related}`
          const { status, text, body } = await w.read(route)
          expect([route, status]).toEqual([route, 200])
          expect([route, leaks(w, text)]).toEqual([route, []])
          const items = (body as { items: { value: string; count?: number }[] })
            .items
          if (kind === 'tag' || kind === 'folder')
            expect([route, items]).toEqual([route, []])
          for (const item of items) {
            expect([route, item.value]).not.toEqual([route, '@bob'])
            expect(item.count ?? 0).toBeLessThanOrEqual(scope.length)
          }
        }
    const handles = (
      (await w.read(`/public/${w.slug}/query/suggest?kind=handle&prefix=a`))
        .body as { items: { value: string }[] }
    ).items.map((item) => item.value)
    expect(handles).toEqual(['@alice'])
  })

  test('what reaches beyond the share is refused by the query alone: a real tag, folder or id answers as a made-up one', async () => {
    const w = await canaries()
    const { ids } = w
    // [the term, a value the archive holds, one it does not]
    const pairs: [string, string, string][] = [
      ['tag:$', w.tag, 'NO-SUCH-TAG'],
      ['-tag:$', w.tag, 'NO-SUCH-TAG'],
      ['cat (tag:$ OR has:image)', w.tag, 'NO-SUCH-TAG'],
      ['folder:$', 'CANARY-FOLDER-a5b6', 'NO-SUCH-FOLDER'],
      ['folder:$', 'CANARY-OTHER-SHARE', 'NO-SUCH-FOLDER'],
      ['folder:$', w.secret.id, MISSING],
      ['folder:$', w.other.id, MISSING],
      ['folder:$', w.shared.id, MISSING],
      ['-folder:$', w.secret.id, MISSING],
      ['related:$', ids.p3!, MISSING],
      ['related:$', ids.p1!, MISSING],
      ['from:$', ids['8']!, MISSING],
      ['from:$', ids['7']!, MISSING],
      ['quotes:$', ids.p3!, MISSING],
      ['reposts:$', ids.p1!, MISSING],
      ['rel:following:$', '@bob', '@nobody'],
      ['rel:mutual:$', '@alice', '@nobody'],
      ['reposted-by:$', '@bob', '@nobody'],
      ['saved:$', '7d', '9d'],
      ['saved:$', '2026-11-01', '2026-11-02'],
      ['saved-since:$', '2020-01-01', '2021-01-01'],
      ['-saved-until:$', '2020-01-01', '2021-01-01'],
    ]
    for (const at of [w.slug, w.profile])
      for (const [term, real, made] of pairs)
        for (const path of ['/collections', '/collections/count']) {
          const related = at === w.profile ? `&related_to=${ids['7']}` : ''
          const ask = (value: string) =>
            w.read(
              `/public/${at}${path}?${q(term.replace('$', value))}${related}`,
            )
          const [a, b] = [await ask(real), await ask(made)]
          const label = term.replace('$', real)
          expect([label, a.status, b.status]).toEqual([label, 400, 400])
          // The value asked for is echoed, as typed; nothing else differs.
          const echoed = a.text.replaceAll(real, made)
          expect([label, echoed]).toEqual([label, b.text])
          expect([label, leaks(w, echoed)]).toEqual([label, []])
          expect(a.body).toMatchObject({ code: 'query_invalid' })
        }
    expect(
      (await w.read(`/public/${w.slug}/collections?${q('saved:7d')}`)).body,
    ).toMatchObject({ kind: 'not_public', detail: { key: 'saved' } })
    expect(
      (await w.read(`/public/${w.slug}/collections?${q(`tag:${w.tag}`)}`)).body,
    ).toMatchObject({ kind: 'unknown_tag' })
  })

  test('a negation and several post types select as they say, within the share', async () => {
    const w = await canaries()
    const { ids } = w
    // On the posts, as the web's posts tab asks.
    const list = (search: string) =>
      w
        .read(`/public/${w.slug}/collections?entity_type=fake.post&${search}`)
        .then((r) => idsOf(r.body))
    const posts = [ids.p1!, ids.p2!].toSorted()
    expect(await list(q('(is:original OR is:quote)'))).toEqual(posts)
    expect(await list('post_type=post,quote')).toEqual(posts)
    expect(await list('post_type=quote')).toEqual([ids.p2])
    expect(await list(`post_type=post,quote&${q('-is:quote')}`)).toEqual([
      ids.p1,
    ])
    expect(await list(q('-is:original -has:video'))).toEqual(
      expect.arrayContaining([ids.p2]),
    )
    expect(await list(q('-is:original'))).not.toContain(ids.p1)
    expect(await list(q('is:repost'))).toEqual([])
    // A query of exclusions alone starts from the share.
    const all = await list('')
    expect(await list(q('-has:video'))).toEqual(all)
  })
})
