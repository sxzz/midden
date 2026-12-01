/**
 * The layout's breakpoints, in em of the app's root (`#app`, style.css),
 * whose font size is the reader's text size (text-size.ts). They are
 * container queries on that root, not media queries, so a larger text size
 * needs a wider window for the same layout: `rail` is 700px at the standard
 * 16px and 875px at 20px. uno.config.ts makes a variant of each (`rail:`,
 * `max-rail:`), scoped CSS writes `@container app (width >= 43.75em)`, and
 * scripts ask layout.ts. Imported by the build config too, so this file
 * imports nothing.
 */
export const BREAKPOINTS = {
  /** A small phone (360px): the gutters narrow. */
  xs: 22.5,
  /** 600px. */
  sm: 37.5,
  /** 700px: the rail and the column take the bottom bar's place. */
  rail: 43.75,
  /** 768px. */
  md: 48,
  /** 1000px: the sidebar beside the column. */
  sidebar: 62.5,
  /** 1100px: the sidebar widens. */
  wide: 68.75,
  /** 1280px: the rail has labels and the column widens. */
  xl: 80,
} as const

export type Breakpoint = keyof typeof BREAKPOINTS
