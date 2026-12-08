# Styling with UnoCSS

The web app is moving from scoped CSS in px to UnoCSS utility classes in rem,
so that the text size setting (Settings → 界面 → 字号, `text-size.ts`) scales
the whole interface: text, spacing, icons, radii and the layout's
breakpoints together. This file is the convention for converting a
component. The pilot that set it: `TabBar.vue`, `ui/TabIcon.vue`,
`SideRail.vue`, `App.vue`, `ui/ListSection.vue`, `ui/ListButton.vue` (now
`ui/ListRow.vue`), `CollectionRow.vue`, `ui/ActionMenu.vue`,
`ui/LockIcon.vue`.

Elk (elk-zone/elk) was the reference: its transformers, icon defaults,
variants and shortcut style are borrowed. One difference matters: Elk's
breakpoints are pixel media queries and do not follow its font size; ours
are container queries in em and do (see Breakpoints).

## Where things are

| File                         | What                                                                |
| ---------------------------- | ------------------------------------------------------------------- |
| `uno.config.ts`              | presets, theme, variants, shortcuts, the page-spacing rewrite       |
| `src/breakpoints.ts`         | the breakpoints, in em; shared by the config and `layout.ts`        |
| `src/layout.ts`              | the breakpoints for scripts (`breakpoints.greaterOrEqual('rail')`)  |
| `src/icons/*.svg`            | the local icon collection (`i-midden-*`)                            |
| `src/style.css`              | colour tokens, `--inset`/`--gutter`/`--radius`, base element styles |
| `src/unocss-classes.test.ts` | fails when a component's own class is also a utility name           |

`style.css` stays the source of truth for colours and the page's spacing:
light, dark, the viewer's `dark-theme`, Telegram and the sheets all swap its
variables, and the theme only points at them.

Light and dark differ only in colour. A card, a group or a row has the same
place, size, corners, padding and borders in both; only colour tokens
(backgrounds, text, the colour of a border, ring or shadow) switch. Never
change a shape for one theme (`dark:` with anything but a colour, or a
`.dark` / `:root:not(.dark)` rule that sets a margin, padding, radius,
border width, display or size): give the theme a colour instead, as
`--card-edge` is a hairline on light's white page and transparent in the
dark. `e2e/theme-shapes.spec.ts` compares the main screens' boxes in both.

## Converting a component

1. Move each rule of `<style scoped>` onto the element it styles, as
   utilities, every length in rem (below). Delete the rule.
2. Keep in scoped CSS only what utilities would say worse (see "What stays
   in scoped CSS"), converted to rem by hand (`px / 16`).
3. Keep a class name only when something outside the component's own style
   selects it: e2e specs and unit tests (`.row`, `.post`, `.name`,
   `.section-body`), another component's `:deep(.x)` or `.x + :deep(.row)`,
   `style.css`, a script's `querySelector`. Search `e2e/`, `src/**/*.ts` and
   `src/**/*.vue` for `.name` before dropping one. Such a hook has no style;
   put it first in the list. No hook may be a utility's name (`sticky`,
   `hidden`, `grid`, `fixed`, `tab`, …): UnoCSS would give it the utility's
   rule. `unocss-classes.test.ts` catches this for classes in a style block.
4. Replace inline `<svg>` icons (see Icons).
5. Run `pnpm lint:fix` from the root (it sorts the classes, rule
   `unocss/order`), then `pnpm lint`, `pnpm typecheck`, `pnpm --filter
@midden/web test` and the e2e specs that cover the component. Compare
   screenshots at 16px and 20px text (Verifying).

At the standard 16px nothing may move: a conversion changes no pixel but the
icons' drawing.

## Mapping CSS to utilities

Lengths are rem. presetWind4's spacing unit is 0.25rem (4px at 16px), so a
px value becomes `px / 4`: `12px` → `3`, `11px` → `2.75`, `2px` → `0.5`,
`1px` → `0.25`. Anything not on that grid goes in brackets in rem:
`min-h-[3.3125rem]`. Never write px in brackets, except for the hairlines
and device sizes below.

| CSS                                                                       | Utility                                                                  |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `padding: 11px var(--gutter)`                                             | `py-2.75 px-gutter`                                                      |
| `padding: 0 var(--inset)`                                                 | `px-inset`                                                               |
| `padding: 0 calc(var(--gutter) + 4px)`                                    | `px-heading`                                                             |
| `margin: 0 0 22px`                                                        | `mb-5.5` (and `mt-0` on an `h2` or `p`, whose own margins are not reset) |
| `gap: 12px` / `column-gap: 6px`                                           | `gap-3` / `gap-x-1.5`                                                    |
| `width: 40px; height: 40px`                                               | `size-10`                                                                |
| `min-height: 48px`                                                        | `min-h-12`                                                               |
| `max-width: 560px`                                                        | `max-w-140`                                                              |
| `width: var(--rail-width)`                                                | `w-[var(--rail-width)]`                                                  |
| `height: calc(100dvh - var(--app-inset-top))`                             | `h-[calc(100dvh-var(--app-inset-top))]`                                  |
| `font-size: 15px`                                                         | `text-15` (our rule: px at 16px → rem; not presetWind4's `text-sm`)      |
| `line-height: 1.45`                                                       | `leading-[1.45]` (unitless; `leading-6` is a length, 1.5rem)             |
| `font-weight: 600` / `700`                                                | `font-semibold` / `font-bold`                                            |
| `color: var(--subtle)`                                                    | `text-subtle`                                                            |
| `color: var(--text)`                                                      | `text-text`                                                              |
| `background: var(--card)`                                                 | `bg-card`                                                                |
| `background: color-mix(in srgb, var(--card) 88%, transparent)`            | `bg-card/88`                                                             |
| any other `color-mix`                                                     | `bg-[color-mix(in_srgb,var(--text)_3%,var(--card))]`                     |
| `border-radius: var(--radius)`                                            | `rounded`                                                                |
| `border-radius: 50%` / `999px`                                            | `rounded-full`                                                           |
| `border-radius: 12px` / `8px` / `6px` / `4px`                             | `rounded-xl` / `rounded-lg` / `rounded-md` / `rounded-sm`                |
| `border-radius: 14px`                                                     | `rounded-3.5` (radius numbers are `n / 4` rem too)                       |
| `overflow: hidden; text-overflow: ellipsis; white-space: nowrap`          | `truncate`                                                               |
| `-webkit-line-clamp: 6` and its partners                                  | `line-clamp-6`                                                           |
| `grid-template-columns: 40px minmax(0, 1fr) auto`                         | `grid-cols-[2.5rem_minmax(0,1fr)_auto]`                                  |
| `grid-row: 1 / span 2`                                                    | `row-[1/span_2]`                                                         |
| `transition: transform 120ms ease`                                        | `transition-transform duration-120` (the default easing is `ease`)       |
| two properties, as `transition: translate 220ms ease, opacity 220ms ease` | `[transition:translate_220ms_ease,opacity_220ms_ease]`                   |
| `@media (prefers-reduced-motion: reduce) { transition: none }`            | `motion-reduce:transition-none`                                          |
| `--card: var(--sheet-card)`                                               | `[--card:var(--sheet-card)]`                                             |
| `.x:not(:empty) { margin-top: 4px }`                                      | `not-empty:mt-1`                                                         |
| `.x > * + *::before { content: '·'; margin: 0 5px }`                      | `[&>*+*]:before:(mx-1.25 content-['·'])`                                 |
| `dialog::backdrop { background: var(--backdrop) }`                        | `backdrop:bg-backdrop`                                                   |

Variant groups are on: `xl:(items-stretch self-stretch)`,
`data-[hidden]:(pointer-events-none translate-y-full opacity-0)`.

### Colours

`page card fill text subtle link destructive separator card-edge raised
raised-fill raised-border primary-fill destructive-fill media-edge
sheet-page sheet-card sheet-fill sheet-edge backdrop`, each its CSS
variable: `text-subtle`, `bg-fill`, `border-separator`, `bg-card/88`. No
`dark:` for colours: the variables already switch. A colour the tokens do
not have stays an arbitrary value, as in the CSS before.

### Page spacing

`inset`, `gutter` and `heading` (= `calc(var(--gutter) + 0.25rem)`, where a
section's heading and footnote start) work with the padding,
margin, gap and position utilities: `px-inset`, `mx-gutter`, `-mx-gutter`,
`px-heading`, `left-inset`. The config rewrites them to `var()` at the
class, so a list that sets its own `--inset` (FilterCard's rows) or the
narrow phone's `--gutter` reaches them. Do not add a theme value that reads
a variable a component may override: presetWind4 turns theme values into
variables of the root, where `var(--inset)` is resolved once.

### Hairlines, strokes and device sizes stay px

- 1px lines: `h-px`, `border` (1px), `shadow-[0_-1px_0_var(--separator)]`,
  `shadow-[inset_0_0_0_1.5px_var(--subtle)]`.
- Focus rings: the 2px outline and its offsets (`style.css`;
  `focus-visible:outline-offset--2`).
- What belongs to the device or Telegram, not the page: safe areas
  (`--app-inset-*`), the 34px home-indicator floor of `--sheet-bottom`,
  Telegram's control row, iOS's 16px minimum for focused fields.

### States

- Hover: `hover:` only applies where the device hovers (`@media (hover:
hover)`, the rule style.css set before UnoCSS), so it never sticks after
  a tap; give touch the same through `active:`. `pressable` does both with
  `bg-fill`, and neither while disabled.
- **Every clickable list item shades** (owner's rule): a link or button
  that is a row of a list, a grouped section (ListSection), the sidebar's
  boxes, a menu or a sheet has `pressable`, so it shades under a hovering
  pointer and while pressed on touch. A row that does nothing (a fact, a
  label beside a switch) has neither. Where a surface has its own fill
  (a sheet in the dark), shade with that one, as ActionMenu's sheet uses
  `--sheet-fill`; the feed's rows keep their lighter hover shade under
  the pressed `--fill`. `e2e/list-hover.spec.ts` hovers the rows of the
  main screens with a mouse and fails on any that does not change.
- **A row's shade spans its card**: a row spans its card or group from
  edge to edge and carries its inset as padding (`px-inset`, or a
  `--row-start` as CaptureOptions' rows), never as a margin, so its shade
  reaches the card's sides; a hairline that starts at the text is a
  pseudo-element (`hairline-between`), not the row's own edge. A row's
  own buttons sit over its right end as siblings, never beside it in a
  flex box that narrows it. A list's row is `ui/ListRow.vue`, which does
  all of this (its `#actions` slot holds the buttons); build one by hand
  only where ListRow cannot be (the feed, ActionMenu's items, rows whose
  text selects). `e2e/row-highlights.spec.ts` hovers every control in a
  card on each list screen and fails on a square shade narrower than the
  card.
- Prefer the element's own state to a class: `aria-[current=page]:` for
  the open tab, `data-[hidden]:` with `:data-hidden="hidden ? '' :
undefined"`, `disabled:`, `not-disabled:active:` (also matches links,
  unlike `enabled:`).
- A choice between whole sets of classes is a ternary or an object:
  `:class="selected ? 'bg-link' : 'shadow-[inset_0_0_0_1.5px_var(--subtle)]'"`.
  Every class must appear whole in the source; never build one from parts
  (`` `text-${size}` ``), which UnoCSS cannot see.
- A group repeated within one component goes in a constant in the script
  (`const LINK = '…'`, `:class="LINK"`); repeated across components, it is
  a shortcut.

## Shortcuts

| Shortcut           | Is                                                                                                                                                                     |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pressable`        | `not-disabled:active:bg-fill not-disabled:hover:bg-fill`; every clickable list row has it (States)                                                                     |
| `icon-button`      | a round icon-only button: `grid place-items-center rounded-full text-subtle pressable`; size it (`icon-button size-9`)                                                 |
| `frosted`          | the translucent bar's blur: `backdrop-saturate-180 backdrop-blur-[1.25rem]`; add the background (`bg-card/88`)                                                         |
| `switch-control`   | an on/off switch (`type="checkbox" role="switch"`)                                                                                                               |
| `row-action`       | a row's own text button (编辑, 删除): a pill around its words, not the row's height; in ListRow's `#actions`                                                        |
| `row-badge`        | a grey tag after a row's label saying its kind or state (收藏夹, 当前设备, 已撤销)                                                                                    |
| `list-notice`      | a message in a list's card (an error, an empty list): text from the inset, a hairline between it and the rows                                                         |
| `card-surface`     | the card of a grouped list (ListSection) or chart: `rounded bg-card`, ringed inside by its `::after`                                                                   |
| `change-entry`     | a history entry under its day: a rail down the left and a dot (ProfileChanges, FollowChanges)                                                                          |
| `hairline-between` | a 1px separator above every row but the first, among siblings with the same class, from `--hairline-start` (0, or `[--hairline-start:var(--inset)]` as ListRow)        |
| `media-hairline`   | a 1px `--media-edge` line inside a media tile's rounded edge (the tile's own `overflow-hidden rounded-*` stay with it)                                                 |
| `viewer-button`    | the media viewer's round 44px button on its dark glass: white, ring white, eased scale and shade; the press (`active:(scale-90 bg-white/16)`) is the caller's          |
| `viewer-menu`      | the viewer's dropdown surface: dark, blurred, rounded, shadowed; the position is the caller's                                                                          |
| `viewer-menu-item` | an item of that menu: a 44px row, lightened under a hovering pointer and while pressed (`pressable`'s shade, but light: the viewer's `--fill` is darker than the menu) |

Add one only for a combination that recurs across components, named for
what it is, and add it to this table.

## Icons

presetIcons renders an icon as a `<span>` with a mask: one colour,
`currentColor`, 1em square by default.

```html
<span class="i-lucide-ellipsis size-4.5" aria-hidden="true" />
```

- `i-lucide-<name>`: Lucide (https://lucide.dev/icons), stroke 2.
- `i-lucide-bold-<name>`: the same with stroke 2.5, for a selected state
  (the open tab). A mask icon cannot change its stroke or fill by CSS, so a
  state is another icon.
- `i-midden-<name>`: `src/icons/<name>.svg`, for what Lucide lacks or what
  must keep its exact drawing (X's padlock, the logo, the relations graph).
  Draw in `currentColor`; a filled state is its own file
  (`relations-filled.svg`).
- Size with `size-*` (`size-6` is 24px at 16px), not width/height
  attributes. A decorative icon is `aria-hidden="true"`; one that is the
  only content says so itself (`role="img" aria-label="私密"`, LockIcon).
- Two colours in one icon (the verified badge's white check) cannot be a
  mask; such an SVG stays inline until it is redrawn as one colour.
- `TabIcon` maps a tab to its pair of icons; the caller sizes it.

| Was (inline SVG)                          | Now                                                |
| ----------------------------------------- | -------------------------------------------------- |
| Explore: magnifier                        | `i-lucide-search` / `i-lucide-bold-search`         |
| Captures: arrow down to a line            | `i-lucide-arrow-down-to-line` / `-bold-`           |
| Settings: gear (filled when open)         | `i-lucide-settings` / `i-lucide-bold-settings`     |
| Relations: three nodes (filled when open) | `i-midden-relations` / `i-midden-relations-filled` |
| Rail logo: the favicon's heap             | `i-midden-logo`                                    |
| Rail: sun / moon                          | `i-lucide-sun` / `i-lucide-moon`                   |
| Rail: Add to Home Screen                  | `i-lucide-square-plus`                             |
| Row: repost arrows                        | `i-lucide-repeat`                                  |
| Row: ⋯                                    | `i-lucide-ellipsis`                                |
| Row: selection check                      | `i-lucide-bold-check`                              |
| X's padlock (`LockIcon`)                  | `i-midden-lock`                                    |

## Breakpoints

Media queries cannot follow the text size (their em is always the browser's
16px), so the layout's breakpoints are container queries: `#app` is the
container `app` (`container: app / inline-size`, style.css), and its em is
the text size. At 20px text the rail needs 875px and the sidebar 1250px.

| Name      | em    | px at 16px | What                             |
| --------- | ----- | ---------- | -------------------------------- |
| `xs`      | 22.5  | 360        | small phone, narrower gutters    |
| `sm`      | 37.5  | 600        |                                  |
| `rail`    | 43.75 | 700        | the rail replaces the bottom bar |
| `md`      | 48    | 768        |                                  |
| `sidebar` | 62.5  | 1000       | the sidebar                      |
| `wide`    | 68.75 | 1100       | the wider sidebar                |
| `xl`      | 80    | 1280       | the rail's labels                |

- Template: `rail:flex` from the breakpoint up, `max-rail:hidden` below it,
  named as Tailwind's `md:` / `max-md:`. The preset's pixel breakpoints are
  removed, so `md:` is the container one.
- Scoped CSS: `@container app (width >= 43.75em) { … }` and `(width <
43.75em)`. Never `@media (min-width)`.
- Script: `layout.ts`, shaped like VueUse's `useBreakpoints` as Elk uses it:
  `breakpoints.greaterOrEqual('rail')`, `.smaller('sidebar')`,
  `.between('rail', 'xl')`, and `isRail`, `hasSidebar`. It measures the
  root's width and em, so it agrees with the CSS. Never `matchMedia` for a
  width.
- What a breakpoint sets for the whole app (the column widths) goes on
  `#app > *`: a container cannot ask about itself.
- Do not give an ancestor of these elements another unnamed container: the
  variants name `app`, but a plain `@container (…)` would ask the nearest.

## What stays in scoped CSS

- Selectors a class cannot say, or says much worse: `:has()`
  (CollectionRow's press), ancestor conditions (`.feed :deep(.section-body)`),
  siblings across components (`.entry + :deep(.row)::before`).
- Styling content a caller passes in by class (ActionMenu's `.action`,
  `.separator`, `.destructive`, with a look per mode), and anything
  `:deep()`.
- `@keyframes`, multi-layer shadows with `color-mix`, and long `calc()`s
  that read better as CSS.
- Third-party DOM (PhotoSwipe, sigma's canvas, the media player).

Write it in rem there too. Scoped CSS outranks utilities (its selectors
carry an attribute), so do not style one property both ways.

## Pitfalls

- A child component's scoped CSS outranks a utility passed to it as a
  class. When that utility must win, make it important:
  `<LoadingImage class="… !min-h-0" />`.
- presetWind4's `text-13` without our rule would be a length (3.25rem);
  `text-<px>` is ours, for font sizes only.
- A card's edge (`--card-edge`) is `card-surface`'s, a 1px ring inside the
  box drawn by its `::after`. A ring outside the box (`0 0 0 1px`) is lost
  where a sticky header or a clipping box meets the card; do not draw one,
  and do not give a `card-surface` element another `::after` or position it
  other than `relative`.
- `transition-[a,b]` does not parse; use the property form
  `[transition:…]`.
- A border needs its style: the preset's reset is off, so `border` alone
  draws nothing. Add `border-solid` to an all-sided border, and `border-t-solid`
  / `border-b-solid` beside `border-t` / `border-b` (`border-solid` would
  give the other sides the default 3px).
- `touch-pan-y` computes to `auto` without the preset's reset; write
  `[touch-action:pan-y]`.
- The `group` class is UnoCSS's marker for `group-hover:` /
  `group-active:` and has no style; `hover:` and `group-hover:` both wait
  for a hovering device.

## Before and after (from the pilot)

ListRow's row (then ListButton), from

```css
.row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 48px;
  padding: 11px var(--inset);
  background: none;
  font-size: 16px;
  color: var(--link);
}
.row + .row::before {
  content: '';
  position: absolute;
  inset: 0 0 auto var(--inset);
  height: 1px;
  background: var(--separator);
}
.row:disabled {
  color: var(--subtle);
  opacity: 1;
}
.row:active:not(:disabled) {
  background: var(--fill);
}
```

to

```ts
const ROW =
  'row hairline-between flex w-full min-h-12 items-center gap-3 bg-transparent px-inset py-2.75 text-16 [--hairline-start:var(--inset)] not-disabled:active:bg-fill disabled:(text-subtle opacity-100)'
```

The bottom bar's tab, from `class="item" :class="{ on }"` and

```css
.item {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 0;
  color: var(--subtle);
  font-size: 11px;
  line-height: 1.2;
}
.item.on {
  color: var(--text);
  font-weight: 600;
}
.item:active svg {
  transform: scale(0.9);
}
.item svg {
  transition: transform 120ms ease;
}
```

to

```html
<AppLink
  class="group min-w-0 flex flex-1 flex-col items-center justify-center gap-0.5 text-11 text-subtle leading-[1.2] aria-[current=page]:(font-semibold text-text) focus-visible:(rounded-xl outline-offset--4)"
  :aria-current="active === tab.value ? 'page' : undefined"
>
  <TabIcon
    class="size-6 transition-transform duration-120 group-active:scale-90 motion-reduce:transition-none"
/></AppLink>
```

The rail's labels, from a `@media (min-width: 1280px)` block to
`class="hidden xl:inline"`; App's shell, from `@media (min-width: 700px) {
.shell { display: flex; … } }` to `rail:(flex items-start justify-center)`.

ListSection's card is `card-surface`, in light and dark alike: white on
light's white page with a hairline ring, lighter than the dark page with
none, and on a sheet's grey without one (SheetDialog sets `--card-edge`).

## Verifying

- `pnpm lint`, `pnpm typecheck`, `pnpm --filter @midden/web test`
  (includes `unocss-classes.test.ts`), and the e2e specs that touch the
  component (`grep -rl` its hook classes and texts in `e2e/`). A pixel
  assertion changes only where the text size legitimately scales it.
- Screenshots before and after at 390×844 and 1280×860, at 16px (the
  default) and 20px text (`localStorage['midden.textSize'] = '20'`), light
  and dark (`localStorage['midden.theme']`). At 16px only icons may differ;
  at 20px everything grows by a quarter and the layout switches later.
