import type { Component } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'

// The Vapor RouterView makes the instance of the route's component itself
// when its slot reads `Component`: before <KeepAlive> applies the key of
// the page shown, so the page cache finds no view kept under that key and
// every return to a page builds it anew (vuejs/router#2984). The library
// and a share render the route's component in their own frame instead
// (ui/EntryPage.vue), from the route the slot gives.

/** The innermost matched route's component, which navigation has loaded. */
export function routeComponent(route: RouteLocationNormalizedLoaded) {
  return route.matched.at(-1)?.components?.default as Component | undefined
}

/** The route's own props, as RouterView reads its `props` option. */
export function routeProps(
  route: RouteLocationNormalizedLoaded,
): Record<string, unknown> {
  const option = route.matched.at(-1)?.props.default
  if (option === true) return route.params
  if (typeof option === 'function') return option(route)
  return option || {}
}
