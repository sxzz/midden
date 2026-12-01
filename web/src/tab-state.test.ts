import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { createRouter, createWebHashHistory, type Router } from 'vue-router'
import { backRoute, goBack } from './navigation'
import {
  activeTab,
  atTabStart,
  backTarget,
  emptyStates,
  enter,
  forget,
  lastPage,
  leave,
  leftScroll,
  readStates,
  resetTab,
  startsAtTop,
  swipesBack,
  switchTab,
  tabStates,
  trackTabs,
} from './tab-state'
import { viewerShown, viewerToReopen } from './viewer-restore'

const entries = (...paths: string[]) => paths.map((path) => ({ path }))

describe('recording each tab', () => {
  it('starts every tab at its root', () => {
    const states = emptyStates()
    expect(lastPage(states, 'explore')).toBe('/')
    expect(lastPage(states, 'relations')).toBe('/relations')
    expect(lastPage(states, 'settings')).toBe('/settings')
    expect(backTarget(states, 'settings')).toBe('/settings')
  })

  it('keeps a tab’s entries as history has them, each going back to the one before', () => {
    let states = enter(emptyStates(), 'explore', 0, '/?tag=a', true)
    states = enter(states, 'explore', 1, '/collection/a')
    states = enter(states, 'explore', 2, '/collection/b')
    expect(states.explore.stack).toEqual(
      entries('/?tag=a', '/collection/a', '/collection/b'),
    )
    expect(backTarget(states, 'explore')).toBe('/collection/a')
    // Back through history cuts the entries after it.
    states = enter(states, 'explore', 1, '/collection/a')
    expect(backTarget(states, 'explore')).toBe('/?tag=a')
    // An entry replaced in place takes its place.
    states = enter(states, 'explore', 2, '/folder/f?tab=post')
    states = enter(states, 'explore', 2, '/folder/f?tab=profile')
    expect(states.explore.stack).toEqual(
      entries('/?tag=a', '/collection/a', '/folder/f?tab=profile'),
    )
    // A root shown within the tab is a page of it, remembered as its root.
    states = enter(states, 'explore', 3, '/?entity_type=x.profile', true)
    expect(states.explore.root).toBe('/?entity_type=x.profile')
    expect(states.explore.stack).toHaveLength(4)
    // The other tabs are untouched.
    expect(states.settings).toEqual(emptyStates().settings)
  })

  it('keeps how a page was left: its scroll and the viewer over it', () => {
    let states = enter(emptyStates(), 'explore', 1, '/collection/a')
    states = leave(states, 'explore', '/collection/a', 640, 'asset-1')
    expect(leftScroll(states, 'explore', '/collection/a')).toBe(640)
    expect(states.explore.stack.at(-1)).toEqual({
      path: '/collection/a',
      viewer: 'asset-1',
    })
    // Gone back to, at the same place, it keeps both.
    const before = states
    states = enter(states, 'explore', 1, '/collection/a')
    expect(states.explore).toEqual(before.explore)
    // Leaving another page than the last changes nothing.
    expect(leave(states, 'explore', '/collection/b', 10)).toBe(states)
    expect(leftScroll(states, 'explore', '/collection/b')).toBeUndefined()
    // Left again with the viewer closed: no viewer.
    states = leave(states, 'explore', '/collection/a', 640)
    expect(states.explore.stack.at(-1)).toEqual({ path: '/collection/a' })
  })

  it('goes back to the root from a page opened directly', () => {
    const states = enter(emptyStates(), 'captures', 0, '/captures/1')
    expect(states.captures.stack).toEqual(entries('/captures/1'))
    expect(backTarget(states, 'captures')).toBe('/captures')
  })

  it('forgets the pages of deleted collections', () => {
    let states = enter(emptyStates(), 'explore', 1, '/collection/a')
    states = enter(states, 'explore', 2, '/collection/a/history/data')
    states = forget(states, (path) => path.startsWith('/collection/a'))
    expect(states.explore.stack).toEqual(entries('/'))
  })
})

describe('the session', () => {
  afterEach(() => sessionStorage.clear())

  it('is read back from session storage, and anything unreadable ignored', () => {
    const tabs = {
      ...emptyStates(),
      captures: {
        root: '/captures',
        stack: [{ path: '/captures' }, { path: '/captures/1', viewer: 'a' }],
        scroll: 120,
      },
      relations: { root: 3, stack: [], scroll: 0 },
    }
    sessionStorage.setItem('midden.tabs', JSON.stringify({ tabs, epoch: 4 }))
    const saved = readStates()
    expect(saved.epoch).toBe(4)
    expect(saved.tabs.captures).toEqual(tabs.captures)
    expect(saved.tabs.relations).toEqual(emptyStates().relations)
    sessionStorage.setItem('midden.tabs', '{')
    expect(readStates()).toEqual({ tabs: emptyStates(), epoch: 0 })
  })
})

describe('following the router', () => {
  const view = defineComponent({ render: () => null })
  let router: Router
  afterEach(() => router.options.history.destroy())
  async function start(path: string) {
    sessionStorage.clear()
    tabStates.value = emptyStates()
    activeTab.value = undefined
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
        { path: '/settings', name: 'settings', component: view },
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
  /** Step through history and wait for the router to settle there. */
  async function step(delta: number, path: string) {
    const there = arrived(path)
    router.go(delta)
    await there
  }

  it('keeps each tab’s history apart: back never enters another tab', async () => {
    await start('/')
    await router.push('/collection/a')
    expect(activeTab.value).toBe('explore')
    // To Captures, deeper into it, and back: Captures' root, not Explore's post.
    await switchTab(router, 'captures')
    expect(shown()).toBe('/captures')
    expect(activeTab.value).toBe('captures')
    expect(atTabStart()).toBe(true)
    expect(router.options.history.state.back).toBeNull()
    await router.push('/captures/1')
    await step(-1, '/captures')
    expect(activeTab.value).toBe('captures')
    expect(atTabStart()).toBe(true)
    // Explore again: its post, its list behind it.
    await router.push('/captures/1')
    await switchTab(router, 'explore')
    expect(shown()).toBe('/collection/a')
    expect(router.options.history.state.back).toBe('/')
    expect(backRoute(router)).toBe('/')
    const back = arrived('/')
    goBack(router)
    await back
    expect(activeTab.value).toBe('explore')
    expect(atTabStart()).toBe(true)
    // Captures kept where it was.
    await switchTab(router, 'captures')
    expect(shown()).toBe('/captures/1')
    expect(router.options.history.state.back).toBe('/captures')
    // Saved for the session.
    expect(
      JSON.parse(sessionStorage.getItem('midden.tabs')!).tabs.captures.stack,
    ).toEqual(entries('/captures', '/captures/1'))
  })

  it('keeps a page opened from a tab in it, and switches on a link to another tab’s root', async () => {
    await start('/captures')
    await router.push('/collection/a')
    expect(activeTab.value).toBe('captures')
    expect(tabStates.value.captures.stack).toEqual(
      entries('/captures', '/collection/a'),
    )
    expect(backRoute(router)).toBe('/captures')
    // A link to Settings switches there, alone in its history.
    const there = arrived('/settings')
    await router.push('/settings')
    await there
    expect(activeTab.value).toBe('settings')
    expect(atTabStart()).toBe(true)
    expect(router.options.history.state.back).toBeNull()
    expect(lastPage(tabStates.value, 'captures')).toBe('/collection/a')
  })

  it('takes another tab’s root in place of a first entry at once, as a page led away from', async () => {
    await start('/captures')
    await router.replace('/')
    expect(shown()).toBe('/')
    expect(activeTab.value).toBe('explore')
    expect(atTabStart()).toBe(true)
  })

  it('resets a tab to its plain root, at the top, and going forward stays there', async () => {
    const scrollTo = vi
      .spyOn(globalThis, 'scrollTo')
      .mockImplementation(() => {})
    await start('/?q=cat')
    await router.push('/collection/a')
    expect(startsAtTop()).toBe(true)
    await resetTab(router, 'explore')
    expect(shown()).toBe('/')
    expect(startsAtTop()).toBe(true)
    expect(scrollTo).toHaveBeenCalledWith(0, 0)
    expect(tabStates.value.explore).toMatchObject({
      root: '/',
      stack: entries('/'),
    })
    // The post left after it in the browser is not gone forward to.
    router.forward()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(shown()).toBe('/')
    // Coming back to that entry later is not a reset.
    await router.push('/collection/b')
    expect(startsAtTop()).toBe(true)
    await step(-1, '/')
    expect(startsAtTop()).toBe(false)
    scrollTo.mockRestore()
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
      // Gone back to by a switch, which the router does not follow.
      await router.push('/collection/b')
      history.scrollRestoration = 'manual'
      dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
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

  it('opens the viewer again on going back to a page left with it open', async () => {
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
  })
})

describe('swipesBack', () => {
  afterEach(() => vi.unstubAllGlobals())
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
    vi.stubGlobal('Telegram', { WebApp: { initData: 'test' } })
    expect(swipesBack()).toBe(false)
  })
})
