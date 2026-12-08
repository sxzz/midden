import { readFileSync } from 'node:fs'
import { FileSystemIconLoader } from '@iconify/utils/lib/loader/node-loaders'
import {
  defineConfig,
  presetIcons,
  presetWind4,
  transformerDirectives,
  transformerVariantGroup,
  type VariantObject,
} from 'unocss'
import { BREAKPOINTS, type Breakpoint } from './src/breakpoints.ts'

// The conventions these set up are in UNOCSS.md.

/** The container the layout's breakpoints ask (style.css, `#app`). */
const CONTAINER = 'app'

/**
 * `rail:x` from the `rail` breakpoint up, `max-rail:x` below it, as
 * presetWind4's own `md:` / `max-md:`, but container queries in em on the
 * app's root, so the layout follows the text size (src/breakpoints.ts).
 * The media-query breakpoints of the preset are emptied below, so none of
 * these names can mean a pixel width.
 */
const names = Object.keys(BREAKPOINTS) as Breakpoint[]
const BREAKPOINT_PREFIX = /^(max-)?([a-z]+):/
const breakpointVariant: VariantObject = {
  name: 'container-breakpoint',
  match(matcher) {
    const found = BREAKPOINT_PREFIX.exec(matcher)
    if (!found || !names.includes(found[2] as Breakpoint)) return
    const max = !!found[1]
    const name = found[2] as Breakpoint
    const index = names.indexOf(name)
    return {
      matcher: matcher.slice(found[0].length),
      handle: (input, next) =>
        next({
          ...input,
          parent: `${input.parent ? `${input.parent} $$ ` : ''}@container ${CONTAINER} (width ${max ? '<' : '>='} ${BREAKPOINTS[name]}em)`,
          // Wider queries after narrower ones, max- ones before both, so
          // `sidebar:` overrides `rail:` and `max-rail:` yields to them.
          parentOrder: max ? 1000 + names.length - index : 2000 + index,
        }),
    }
  },
  multiPass: true,
  autocomplete: ['(max-)?(xs|sm|rail|md|sidebar|wide|xl):'],
}

/** A variant inside an at-rule, such as `coarse-pointer:` (Elk's). */
const atRule = (name: string, parent: string): VariantObject => ({
  name,
  match(matcher) {
    if (!matcher.startsWith(`${name}:`)) return
    return {
      matcher: matcher.slice(name.length + 1),
      handle: (input, next) =>
        next({
          ...input,
          parent: `${input.parent ? `${input.parent} $$ ` : ''}${parent}`,
        }),
    }
  },
})

/**
 * `hover:` only where the device hovers, so a tap never leaves it behind
 * (style.css's rule before UnoCSS); touch gets `active:` instead. It
 * replaces the preset's own `hover:` and `group-hover:`.
 */
const HOVER_PREFIX = /^(group-)?hover:/
const hoverVariant: VariantObject = {
  name: 'hover',
  match(matcher) {
    const found = HOVER_PREFIX.exec(matcher)
    if (!found) return
    const scope = found[1] ? '.group:hover ' : ''
    return {
      matcher: matcher.slice(found[0].length),
      handle: (input, next) =>
        next({
          ...input,
          parent: `${input.parent ? `${input.parent} $$ ` : ''}@media (hover: hover)`,
          ...(scope
            ? { prefix: `${scope}${input.prefix}` }
            : { selector: `${input.selector}:hover` }),
        }),
    }
  },
  multiPass: true,
}

const lucide = JSON.parse(
  readFileSync(
    new URL(import.meta.resolve('@iconify-json/lucide/icons.json')),
    'utf8',
  ),
) as {
  width?: number
  icons: Record<string, { body: string; width?: number }>
}

/**
 * Lucide drawn with a heavier stroke, for the selected state of an icon
 * (the open tab): `i-lucide-bold-search`. A mask icon has one colour and a
 * fixed stroke, so the bolder weight is an icon of its own.
 */
function boldLucide(name: string) {
  const icon = lucide.icons[name]
  if (!icon) return
  const size = icon.width ?? lucide.width ?? 24
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">${icon.body.replaceAll('stroke-width="2"', 'stroke-width="2.5"')}</svg>`
}

/**
 * The page's own spacing, as spacing utilities: `px-inset`, `mx-gutter`,
 * `px-heading` (where a section's heading and footnote start, a little in
 * from the gutter). Rewritten to arbitrary values before matching, so the
 * variable is read where the class is used: a theme value would become a
 * variable of the root, fixed there, and a list that sets its own
 * `--inset` (ListSection in light) or the narrow phone's `--gutter` would
 * not reach it.
 */
const SPACES: Record<string, string> = {
  inset: 'var(--inset)',
  gutter: 'var(--gutter)',
  heading: 'calc(var(--gutter)+0.25rem)',
}
const SPACE_UTILITY =
  /(^|:)(-?(?:p|m|scroll-p|scroll-m)[xytrblse]?|-?gap(?:-[xy])?|-?space-[xy]|-?(?:left|right|top|bottom|start|end)|-?inset-[xy])-(inset|gutter|heading)$/

/** Text sizes by their pixels at the standard 16px: `text-15` is 0.9375rem. */
const textSize = /^text-(\d+(?:\.5)?)$/

export default defineConfig({
  presets: [
    // Ahead of presetWind4, whose own `hover:` would match first.
    {
      name: 'midden:variants',
      variants: [
        hoverVariant,
        breakpointVariant,
        atRule('coarse-pointer', '@media (pointer: coarse)'),
        atRule('fine-pointer', '@media (pointer: fine)'),
      ],
    },
    presetWind4({
      // style.css is the base: its element defaults, focus rings and colours
      // came before UnoCSS and the unconverted components rely on them.
      preflights: { reset: false },
      dark: 'class',
    }),
    presetIcons({
      collections: {
        // Icons Lucide lacks, or that keep their exact drawing (src/icons).
        midden: FileSystemIconLoader('./src/icons'),
        'lucide-bold': boldLucide,
      },
      extraProperties: {
        display: 'inline-block',
        'vertical-align': 'middle',
        // In a crowded flex row an icon keeps its size (Elk's min-width).
        'flex-shrink': '0',
      },
    }),
  ],
  transformers: [transformerDirectives(), transformerVariantGroup()],
  // One rule per utility. Merged, utilities with the same declarations
  // share a selector list, and a browser drops the whole list for one
  // pseudo-element it does not know: `[&::-moz-progress-bar]:bg-link`
  // took `.bg-link` with it in Chrome, `[&::-webkit-scrollbar]:hidden`
  // would take `.hidden` in Firefox.
  mergeSelectors: false,
  preprocess: (matcher) =>
    matcher.replace(
      SPACE_UTILITY,
      (_, start: string, utility: string, name: string) =>
        `${start}${utility}-[${SPACES[name]}]`,
    ),
  theme: {
    // No pixel breakpoints: the container variants above replace them.
    breakpoint: {},
    verticalBreakpoint: {},
    // The colour tokens of style.css, which stay the source of truth
    // (light, dark, the viewer's dark-theme and the sheets swap them).
    colors: {
      page: 'var(--page)',
      card: 'var(--card)',
      fill: 'var(--fill)',
      text: 'var(--text)',
      subtle: 'var(--subtle)',
      link: 'var(--link)',
      destructive: 'var(--destructive)',
      separator: 'var(--separator)',
      'card-edge': 'var(--card-edge)',
      raised: 'var(--raised)',
      'raised-fill': 'var(--raised-fill)',
      'raised-border': 'var(--raised-border)',
      'primary-fill': 'var(--primary-fill)',
      'destructive-fill': 'var(--destructive-fill)',
      'media-edge': 'var(--media-edge)',
      'sheet-page': 'var(--sheet-page)',
      'sheet-card': 'var(--sheet-card)',
      'sheet-fill': 'var(--sheet-fill)',
      'sheet-edge': 'var(--sheet-edge)',
      backdrop: 'var(--backdrop)',
    },
    // `rounded` is the cards' and groups' corner.
    radius: { DEFAULT: 'var(--radius)' },
    // Transitions ease as CSS's own default does, which the app's CSS used.
    default: { transition: { timingFunction: 'ease' } },
  },
  rules: [
    [
      textSize,
      ([, px]) => ({ 'font-size': `${Number(px) / 16}rem` }),
      { autocomplete: 'text-<num>' },
    ],
  ],
  shortcuts: [
    // A bar that floats over the page: translucent, blurring what passes
    // under it (the bottom bar, the sticky headers and page tabs), by
    // 1.25rem or as given (`frosted-[0.75rem]`). The blur is a layer behind
    // the bar's content, not on the bar: Safari 26 on iOS colours the room
    // under its toolbar and the status bar after a fixed or sticky bar at
    // that edge, and a backdrop-filter on the bar makes it give up and
    // fill with the page's colour, kept through a change of theme
    // (WebKit's `LocalFrameView::fixedContainerEdges`). The bar is
    // positioned and has a z-index, so the layer stays inside it; its own
    // background, at least 75% opaque, is what Safari takes.
    [
      /^frosted(?:-\[(.+)\])?$/,
      ([, blur = '1.25rem']) =>
        `before:(content-empty pointer-events-none absolute inset-0 -z-1 rounded-[inherit] backdrop-saturate-180 backdrop-blur-[${blur}])`,
    ],
    {
      // A control that shades while pressed, and under a hovering pointer,
      // unless disabled (a link is never :disabled, so it always does).
      pressable: 'not-disabled:active:bg-fill not-disabled:hover:bg-fill',
      // An on/off switch on a checkbox (`role="switch"`).
      'switch-control':
        'relative m-0 h-7 w-11.5 flex-none cursor-pointer appearance-none rounded-3.5 bg-fill [transition:background_160ms_ease] checked:bg-link disabled:(cursor-default opacity-50) after:(content-empty absolute left-0.5 top-0.5 size-6 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.25)] [transition:transform_160ms_ease]) checked:after:translate-x-4.5 motion-reduce:(transition-none after:transition-none)',
      // A row's own text button (编辑, 删除): shaded around its words alone,
      // not the row's height. The last one's words end at the row's inset.
      'row-action':
        'shrink-0 rounded-full px-3 py-1.5 text-15 pressable disabled:text-subtle last:mr-[calc(var(--inset)-0.75rem)]',
      // A word after a row's label that says what kind or state it is
      // (收藏夹, 当前设备, 已撤销): a grey tag on the text's line.
      'row-badge':
        'ml-1.5 inline-block whitespace-nowrap rounded-md bg-fill px-1.5 py-0.25 align-[0.125rem] text-12 text-subtle',
      // A round icon-only button; its size comes with it (`icon-button size-9`).
      'icon-button':
        'grid place-items-center rounded-full text-subtle pressable',
      // The card of a grouped list or chart, edged by a 1px ring (a hairline
      // on light's white page, none in the dark or on a sheet). The ring is
      // inside the card, so a sticky header or a clipping box that meets the
      // card cannot hide it, and over its content, so no row's fill can.
      'card-surface':
        'relative rounded bg-card after:(pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_var(--card-edge)] content-empty)',
      // A history entry under its day: a rail down the left joins the day's
      // entries and a dot marks each one (ProfileChanges, FollowChanges).
      'change-entry':
        'relative pb-3 pl-5 last:pb-0 before:(content-empty absolute -bottom-1.5 left-1 top-1.5 w-0.5 bg-separator) last:before:(bottom-auto h-0) after:(content-empty absolute left-0 top-1.25 size-2.5 rounded-full bg-link)',
      // A hairline above each of a list's rows but the first, from
      // `--hairline-start` (0 by default; `[--hairline-start:var(--inset)]`
      // starts it where the row's text does, as iOS's grouped lists).
      'hairline-between':
        'relative [&+&]:before:(content-empty absolute top-0 right-0 left-[var(--hairline-start,0px)] h-px bg-separator)',
      // A hairline inside a media tile's own rounded edge, so dark media
      // stays apart from a dark page and from its neighbour across the gap.
      'media-hairline':
        'relative after:(pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_var(--media-edge)] content-empty)',
      // The media viewer's round button on its dark glass (close, download,
      // the quality and overflow menus): press shading and scale are the
      // caller's (`active:(scale-90 bg-white/16)`), the ring is white.
      'viewer-button':
        'grid size-11 place-items-center rounded-full p-0 text-white [transition:scale_220ms_cubic-bezier(0.32,0.72,0,1),background-color_160ms_ease] focus-visible:outline-white motion-reduce:transition-none',
      // The viewer's dropdown surface and its items (position is the caller's).
      'viewer-menu':
        'pointer-events-auto rounded-4.5 bg-[rgba(34,34,36,0.94)] p-1.5 shadow-[inset_0_0_0_0.5px_rgba(255,255,255,0.12),0_12px_36px_rgba(0,0,0,0.5)] backdrop-blur-[1.625rem] backdrop-saturate-180',
      'viewer-menu-item':
        'flex min-h-11 w-full items-center rounded-xl text-16 whitespace-nowrap active:bg-white/12 hover:bg-white/12 focus-visible:outline-white',
      // A message in a list's card (a load error, a failed page, an empty
      // list): its text from the rows' inset, a hairline between it and the
      // rows as between rows (a ListRow's).
      'list-notice':
        'm-0 px-[var(--inset)] py-3.5 text-15 leading-[1.5] hairline-between [--hairline-start:var(--inset)]',
      // The login, invite and passkey pages: their title, the full-width
      // text buttons of the card, the error under it and its text fields.
      'login-title': 'mt-0 mb-5.5 text-center text-24 font-bold',
      'login-action':
        'w-full min-h-13 text-center text-17 text-link not-disabled:pressable disabled:text-subtle',
      'login-error':
        'm-0 px-[calc(var(--gutter)+0.25rem)] text-center text-15 leading-[1.6] text-destructive',
      'login-input':
        'block w-full px-3.25 py-2.75 border-0 rounded-xl bg-fill text-text text-16 leading-[1.55]',
      // What the desktop sidebars put in their boxes (`.aside-box`, in
      // SidebarFrame): a link under a heading, a line of figures, and a row
      // that leads somewhere with a count after it. Their rings are drawn
      // inside, as the box clips what goes past its edge.
      'aside-more':
        'block px-4 py-2.25 text-14 text-link pressable focus-visible:outline-offset--2',
      'aside-facts': 'm-0 px-4 pt-0.5 pb-1.5 text-14 text-subtle tabular-nums',
      'aside-row':
        'items-center px-4 py-2.5 text-15 text-text pressable aria-[current=page]:font-bold focus-visible:outline-offset--2',
      'aside-row-name': 'min-w-0 flex-1 truncate',
      'aside-row-count': 'flex-none text-13 text-subtle tabular-nums',
    },
  ],
})
