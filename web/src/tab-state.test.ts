import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineVaporComponent } from 'vue'
import { createRouter, createWebHashHistory, type Router } from 'vue-router'
import {
  entryId,
  pageId,
  readEntryState,
  resetEntries,
  writeEntryState,
} from './entry-state'
import { backRoute, goBack } from './navigation'
import {
  activeTab,
  backToRoot,
  emptyStacks,
  forget,
  lastPage,
  opened,
  openInTab,
  readStates,
  resetTab,
  resetTabs,
  returnToRoot,
  swipesBack,
  switchTab,
  tabStacks,
  tapOn,
  trackTabs,
  type Page,
} from './tab-state'
import { fakeHost } from './testing/host'
import { viewerShown, viewerToReopen } from './viewer-restore'
import type { Host } from './host'

const telegram = vi.hoisted(() => ({ host: undefined as Host | undefined }))
vi.mock('./host', async (original) => ({
  ...(await original<typeof import('./host')>()),
  host: () => telegram.host,
}))

/** Pages by their addresses; `*` marks a tab's own root page. */
const pages = (...paths: string[]): Page[] =>
  paths.map((path, index) => ({
    id: `p${index}`,
    path: path.replace(/^\*/, ''),
    ...(path.startsWith('*') ? { root: true as const } : {}),
  }))
const paths = (stack: Page[]) => stack.map((page) => page.path)

describe('each tab’s own history', () => {
  it('starts every tab at its root', () => {
    const stacks = emptyStacks()
    expect(lastPage(stacks, 'explore')).toBe('/')
    expect(lastPage(stacks, 'relations')).toBe('/relations')
    expect(lastPage(stacks, 'settings')).toBe('/settings')
    expect(stacks.captures).toHaveLength(1)
    expect(stacks.captures[0]!.root).toBe(true)
  })

  it('adds the pages opened, no further back than its depth', () => {
    let stack = pages('*/')
    for (let n = 0; n < 40; n++)
      stack = opened(stack, { id: `n${n}`, path: `/collection/${n}` })
    expect(stack).toHaveLength(30)
    expect(stack.at(-1)!.path).toBe('/collection/39')
  })

  it('forgets the pages of deleted collections', () => {
    const stacks = {
      ...emptyStacks(),
      explore: pages('*/', '/collection/a', '/collection/b'),
      captures: pages('/collection/a'),
    }
    const { stacks: next, ids } = forget(stacks, (path) =>
      path.startsWith('/collection/a'),
    )
    expect(paths(next.explore)).toEqual(['/', '/collection/b'])
    // A tab left with nothing starts over at its root.
    expect(paths(next.captures)).toEqual(['/captures'])
    expect(ids).toEqual(['p1', 'p0'])
    expect(forget(stacks, () => false).stacks).toBe(stacks)
  })

  it('says what a tap on the open tab does', () => {
    // On a page opened from the root: back to the root page.
    expect(tapOn(pages('*/?q=cat', '/collection/a'), 'explore')).toBe('root')
    // Another tab's root shown in this one is a page opened from it.
    expect(tapOn(pages('*/', '/relations'), 'explore')).toBe('root')
    // On the root page with anything in its address: the plain root.
    expect(tapOn(pages('*/?q=cat'), 'explore')).toBe('reset')
    expect(tapOn(pages('*/captures/watches'), 'captures')).toBe('reset')
    // On the plain root: the top.
    expect(tapOn(pages('*/'), 'explore')).toBe('top')
    expect(tapOn(pages('*/', '/collection/a', '*/'), 'explore')).toBe('top')
  })

  it('goes back to the last root page under the page shown', () => {
    const stack = pages('*/', '/collection/a', '*/?q=cat', '/collection/b')
    expect(backToRoot(stack, 'explore')).toEqual(stack.slice(0, 3))
    // From a root page shown further in: the one before it.
    expect(backToRoot(stack.slice(0, 3), 'explore')).toEqual(stack.slice(0, 1))
    // A page opened directly has none: a new plain root.
    const fresh = backToRoot(pages('/collection/a'), 'explore')
    expect(paths(fresh)).toEqual(['/'])
    expect(fresh[0]!.root).toBe(true)
  })
})

describe('the session', () => {
  afterEach(() => sessionStorage.clear())

  it('is read back from session storage, and anything unreadable ignored', () => {
    const tabs = {
      ...emptyStacks(),
      captures: pages('*/captures', '/captures/1'),
      relations: [{ id: 3, path: '/relations' }],
      settings: [],
    }
    const places = [
      [0, 'p0'],
      [1, 'p1'],
      ['2', 'p2'],
    ]
    sessionStorage.setItem('midden.tabs', JSON.stringify({ tabs, places }))
    const saved = readStates()
    expect(saved.tabs.captures).toEqual(tabs.captures)
    expect(paths(saved.tabs.relations)).toEqual(['/relations'])
    expect(paths(saved.tabs.settings)).toEqual(['/settings'])
    expect(saved.places).toEqual(places.slice(0, 2))
    sessionStorage.setItem('midden.tabs', '{')
    expect(paths(readStates().tabs.explore)).toEqual(['/'])
    expect(readStates().places).toEqual([])
  })
})

describe('following the router', () => {
  const view = defineVaporComponent(() => [])
  let router: Router
  afterEach(() => router.options.history.destroy())
  async function start(path: string) {
    sessionStorage.clear()
    resetTabs()
    resetEntries()
    location.hash = path
    // jsdom's popstate for the new hash, before the router listens.
    await new Promise((resolve) => setTimeout(resolve, 10))
    router = createRouter({
      history: createWebHashHistory(),
      routes: [
        { path: '/', name: 'collections', component: view },
        { path: '/collection/:id', name: 'collection', component: view },
        { path: '/captures', name: 'captures', component: view },
        { path: '/captures/:id', name: 'capture', component: view },
        { path: '/relations', name: 'relations', component: view },
        { path: '/settings', name: 'settings', component: view },
        {
          path: '/s/:slug',
          name: 'share',
          component: view,
          meta: { public: true },
        },
        {
          path: '/s/:slug/collection/:id',
          name: 'share-collection',
          component: view,
          meta: { public: true },
        },
        {
          path: '/login',
          name: 'login',
          component: view,
          meta: { setup: 'login' },
        },
      ],
    })
    trackTabs(router)
    await router.push(path)
    await router.isReady()
  }
  /** Wait for a navigation to arrive at `path`. */
  const arrived = (path: string) =>
    new Promise<void>((resolve) => {
      const stop = router.afterEach((to, _from, failure) => {
        if (failure || to.fullPath !== path) return
        stop()
        resolve()
      })
    })
  const shown = () => router.currentRoute.value.fullPath
  /** Step through the browser's history and wait for the router to settle. */
  async function step(delta: number, path: string) {
    const there = arrived(path)
    router.go(delta)
    await there
  }
  /** The app's own Back, waited for. */
  async function back(path: string) {
    const there = arrived(path)
    goBack(router)
    await there
  }
  const stack = () => paths(tabStacks.value[activeTab.value!])

  it('leaves the browser’s history as visited: its Back crosses tabs in order', async () => {
    await start('/')
    await router.push('/collection/a')
    await switchTab(router, 'captures')
    expect(shown()).toBe('/captures')
    expect(activeTab.value).toBe('captures')
    // A switch is one more entry, with the page left behind it.
    expect(router.options.history.state.back).toBe('/collection/a')
    await router.push('/captures/1')
    // Back through the visits: Captures' records, Explore's post, its list.
    await step(-1, '/captures')
    expect(activeTab.value).toBe('captures')
    await step(-1, '/collection/a')
    expect(activeTab.value).toBe('explore')
    expect(stack()).toEqual(['/', '/collection/a'])
    await step(-1, '/')
    expect(activeTab.value).toBe('explore')
    expect(stack()).toEqual(['/'])
    // And forward again, each entry in the tab it was shown in.
    await step(3, '/captures/1')
    expect(activeTab.value).toBe('captures')
    expect(stack()).toEqual(['/captures', '/captures/1'])
    // Saved for the session.
    expect(
      paths(JSON.parse(sessionStorage.getItem('midden.tabs')!).tabs.captures),
    ).toEqual(['/captures', '/captures/1'])
  })

  it('remembers a setup page without the token in its fragment', async () => {
    const token = 'T'.repeat(43)
    const saved = () => sessionStorage.getItem('midden.tabs')!
    await start('/')
    await router.push({ path: '/login', hash: `#${token}` })
    // The address has it; what is kept for the session does not.
    expect(shown()).toBe(`/login#${token}`)
    expect(activeTab.value).toBeUndefined()
    expect(saved()).toContain('"/login"')
    expect(saved()).not.toContain(token)
    // Nor once the page is left, signed in.
    await router.replace('/')
    expect(activeTab.value).toBe('explore')
    expect(saved()).not.toContain(token)
    // A page of the app keeps its whole address, fragment and all.
    await router.push({ path: '/collection/a', hash: '#media' })
    expect(saved()).toContain('/collection/a#media')
  })

  it('keeps the app’s own Back inside the tab', async () => {
    await start('/')
    await router.push('/collection/a')
    const post = pageId.value
    const visit = entryId.value
    writeEntryState('note', 'as left')
    await switchTab(router, 'captures')
    await router.push('/captures/1')
    // The entry behind is the page before it in the tab: a step back.
    expect(backRoute(router)).toBe('/captures')
    await back('/captures')
    expect(activeTab.value).toBe('captures')
    expect(router.options.history.state.forward).toBe('/captures/1')
    // The tab's first page has nowhere to go: not into Explore's post behind.
    expect(backRoute(router)).toEqual({ name: 'captures' })
    goBack(router)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(shown()).toBe('/captures')
    // Explore again: the post it was left on, the same page, in a new entry.
    await switchTab(router, 'explore')
    expect(shown()).toBe('/collection/a')
    expect(pageId.value).toBe(post)
    // The new entry starts as the page was left, and goes its own way.
    expect(entryId.value).not.toBe(visit)
    expect(readEntryState('note')).toBe('as left')
    writeEntryState('note', 'since')
    expect(readEntryState('note', visit)).toBe('as left')
    expect(router.options.history.state.back).toBe('/captures')
    // Its Back is Explore's list, in this entry's place; the browser's Back
    // from there still returns to Captures.
    expect(backRoute(router)).toBe('/')
    await back('/')
    expect(activeTab.value).toBe('explore')
    expect(stack()).toEqual(['/'])
    expect(router.options.history.state.back).toBe('/captures')
    await step(-1, '/captures')
    expect(activeTab.value).toBe('captures')
  })

  it('keeps Back inside the tab while a step through history is on its way', async () => {
    await start('/')
    await router.push('/collection/a')
    await switchTab(router, 'captures')
    await router.push('/captures/1')
    // Pressed twice at once: one step, not a second from the same page,
    // which would land in Explore's post behind Captures' records.
    const steps = vi.spyOn(router, 'back')
    const first = arrived('/captures')
    goBack(router)
    goBack(router)
    expect(steps).toHaveBeenCalledOnce()
    await first
    expect(activeTab.value).toBe('captures')
    await router.push('/captures/1')
    // The browser's own Back: it is on Captures' records already, the router
    // still on its way there (a view to load), and the tab's history says
    // the record.
    let release = () => {}
    const stop = router.beforeEach(
      () => new Promise<void>((resolve) => (release = resolve)),
    )
    const there = arrived('/captures')
    router.go(-1)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(location.hash).toBe('#/captures')
    expect(shown()).toBe('/captures/1')
    // Back by that history would be one more step: into Explore's post.
    goBack(router)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(location.hash).toBe('#/captures')
    stop()
    release()
    await there
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(shown()).toBe('/captures')
    expect(activeTab.value).toBe('captures')
    // Arrived: Back works again, by the tab's history as it is now.
    await router.push('/captures/2')
    await back('/captures')
    expect(stack()).toEqual(['/captures'])
  })

  it('keeps a page opened from a tab in it, another tab’s root included', async () => {
    await start('/captures')
    await router.push('/collection/a')
    expect(activeTab.value).toBe('captures')
    await router.push('/relations?of=x')
    expect(activeTab.value).toBe('captures')
    expect(stack()).toEqual(['/captures', '/collection/a', '/relations?of=x'])
    // There it is a page like any other: Back returns from it, and a tap on
    // the open tab leads back to the tab's own root.
    expect(tapOn(tabStacks.value.captures, 'captures')).toBe('root')
    expect(backRoute(router)).toBe('/collection/a')
    await back('/collection/a')
    await back('/captures')
    expect(activeTab.value).toBe('captures')
    // The Relations tab itself was never entered.
    expect(paths(tabStacks.value.relations)).toEqual(['/relations'])
  })

  it('opens the navigation’s own links in their tab, switching to it', async () => {
    await start('/captures')
    await router.push('/captures/1')
    await switchTab(router, 'explore')
    await router.push('/collection/a')
    await switchTab(router, 'captures')
    // The sidebar's search, from Captures: Explore's root, its history
    // starting over there.
    await openInTab(router, '/?q=cat')
    expect(shown()).toBe('/?q=cat')
    expect(activeTab.value).toBe('explore')
    expect(stack()).toEqual(['/?q=cat'])
    expect(tapOn(tabStacks.value.explore, 'explore')).toBe('reset')
    // One more entry: Captures' record is behind it, and stays its tab's.
    expect(router.options.history.state.back).toBe('/captures/1')
    expect(paths(tabStacks.value.captures)).toEqual([
      '/captures',
      '/captures/1',
    ])
    // A page that is no root is opened from the page its tab was left on.
    await openInTab(router, '/captures/2')
    expect(activeTab.value).toBe('captures')
    expect(stack()).toEqual(['/captures', '/captures/1', '/captures/2'])
    // In the open tab it is a link like any other.
    await openInTab(router, '/captures')
    expect(stack()).toEqual([
      '/captures',
      '/captures/1',
      '/captures/2',
      '/captures',
    ])
  })

  it('opens an address in its own tab, and a page led away from a first entry too', async () => {
    await start('/collection/a')
    expect(activeTab.value).toBe('explore')
    // Opened directly, Back gives way to the tab's root.
    expect(backRoute(router)).toBe('/')
    await back('/')
    expect(stack()).toEqual(['/'])
    await start('/captures')
    await router.replace('/')
    expect(shown()).toBe('/')
    expect(activeTab.value).toBe('explore')
    // A public page has no tab.
    await start('/s/abc')
    expect(activeTab.value).toBeUndefined()
    expect(entryId.value).not.toBe('')
    expect(pageId.value).toBe(entryId.value)
  })

  it('goes back within a public link whose slug is in another script', async () => {
    const cats = `/s/${encodeURIComponent('猫猫合集')}`
    await start(cats)
    await router.push(`${cats}/collection/a`)
    expect(router.currentRoute.value.params.slug).toBe('猫猫合集')
    expect(backRoute(router)).toBe(cats)
    // Another share behind, even one whose slug starts the same: not there.
    const kittens = `/s/${encodeURIComponent('猫猫')}`
    await start(kittens)
    await router.push(`${cats}/collection/a`)
    expect(router.options.history.state.back).toBe(kittens)
    expect(backRoute(router)).not.toBe(kittens)
  })

  it('returns to the tab’s root page as it was, then resets it', async () => {
    await start('/?q=cat')
    const root = pageId.value
    await router.push('/collection/a')
    await router.push('/collection/b')
    expect(tapOn(tabStacks.value.explore, 'explore')).toBe('root')
    await returnToRoot(router, 'explore')
    // The same page, filters and all, in a new entry: nothing rewritten.
    expect(shown()).toBe('/?q=cat')
    expect(pageId.value).toBe(root)
    expect(stack()).toEqual(['/?q=cat'])
    expect(router.options.history.state.back).toBe('/collection/b')
    expect(tapOn(tabStacks.value.explore, 'explore')).toBe('reset')
    await resetTab(router, 'explore')
    expect(shown()).toBe('/')
    expect(pageId.value).not.toBe(root)
    expect(stack()).toEqual(['/'])
    expect(tapOn(tabStacks.value.explore, 'explore')).toBe('top')
    // The browser's Back: the filtered list again, as it was.
    await step(-1, '/?q=cat')
    expect(pageId.value).toBe(root)
  })

  it('gives each entry a page of its own, the same address opened twice included', async () => {
    await start('/')
    await router.push('/collection/a')
    const first = entryId.value
    writeEntryState('note', 'first')
    await router.push('/collection/b')
    await router.push('/collection/a')
    const second = entryId.value
    expect(second).not.toBe(first)
    expect(readEntryState('note')).toBeUndefined()
    writeEntryState('note', 'second')
    await step(-2, '/collection/a')
    expect(entryId.value).toBe(first)
    expect(readEntryState('note')).toBe('first')
    await step(2, '/collection/a')
    expect(entryId.value).toBe(second)
    expect(readEntryState('note')).toBe('second')
    // Filters changed in place are the same page.
    await step(-3, '/')
    const list = entryId.value
    await router.replace('/?q=cat')
    expect(entryId.value).toBe(list)
    expect(stack()).toEqual(['/?q=cat'])
    // The page under a later entry is known by the address it has now.
    await step(1, '/collection/a')
    expect(backRoute(router)).toBe('/?q=cat')
  })

  it('puts the scroll restoration on every entry shown, also on those from before', async () => {
    const iPhone =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'
    vi.stubGlobal('navigator', { ...navigator, userAgent: iPhone })
    try {
      await start('/')
      expect(history.scrollRestoration).toBe('auto')
      // An entry an earlier version left manual, pushed from and gone
      // back to: each is the browser's again.
      history.scrollRestoration = 'manual'
      await router.push('/collection/a')
      expect(history.scrollRestoration).toBe('auto')
      history.scrollRestoration = 'manual'
      await step(-1, '/')
      expect(history.scrollRestoration).toBe('auto')
    } finally {
      vi.unstubAllGlobals()
    }
    // Elsewhere the app restores scroll itself, on every entry too.
    await start('/')
    expect(history.scrollRestoration).toBe('manual')
    history.scrollRestoration = 'auto'
    await router.push('/collection/a')
    expect(history.scrollRestoration).toBe('manual')
  })

  it('opens the viewer again on coming back to a page left with it open', async () => {
    await start('/')
    viewerShown.value = 'asset-1'
    await router.push('/collection/a')
    viewerShown.value = undefined
    expect(viewerToReopen.value).toBeUndefined()
    await step(-1, '/')
    expect(viewerToReopen.value).toBe('asset-1')
    // Gone forward to, the post had none.
    await step(1, '/collection/a')
    expect(viewerToReopen.value).toBeUndefined()
    // Left with the viewer closed, the list forgets it.
    await step(-1, '/')
    await router.push('/collection/b')
    await step(-1, '/')
    expect(viewerToReopen.value).toBeUndefined()
  })
})

describe('swipesBack', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    telegram.host = undefined
  })
  const agent = (userAgent: string, maxTouchPoints = 0) =>
    vi.stubGlobal('navigator', { userAgent, maxTouchPoints })
  it("is Safari's on an iPhone or iPad, not elsewhere nor in Telegram", () => {
    agent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148',
    )
    expect(swipesBack()).toBe(true)
    agent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 5)
    expect(swipesBack()).toBe(true)
    agent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15')
    expect(swipesBack()).toBe(false)
    agent('Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile')
    expect(swipesBack()).toBe(false)
    agent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148',
    )
    telegram.host = fakeHost()
    expect(swipesBack()).toBe(false)
  })
})
