import { stackSheet } from './sheet-stack'

/**
 * Where focus starts in a sheet or dialog. `showModal` moves it to the first
 * control, which Safari on a touch screen then rings as if a key had moved
 * there; in a confirmation that is the red button. So a sheet opened by a
 * finger or a pen holds focus itself (a screen reader still starts inside
 * it, and Tab reaches the controls), while one opened from the keyboard,
 * or with a mouse, starts on its first control as before. A text field
 * first in the sheet keeps focus either way: it is there to be typed in.
 *
 * On an iPhone or an iPad a text field taking focus scrolls the page behind
 * the sheet to show it, `preventScroll` and the root's `overflow: hidden`
 * notwithstanding, and again once the keyboard is up should the field be
 * under it. So there a field takes focus a long way above the screen for
 * the moment it is measured (`focusInPlace`), and a field tapped while the
 * keyboard is down is handed the keyboard by a stand-in at the top of the
 * screen, after the keyboard is up and the card risen on it (`guardFocus`).
 */

/** What was used last: a key, or the type of the pointer last pressed. */
let input = ''
let tracking = false

/**
 * Starts noting what was used last (main.ts, before anything opens). The
 * click that opens a sheet came from it, as did the one that opened the
 * menu a confirmation follows.
 */
export function trackInput() {
  if (tracking) return
  tracking = true
  addEventListener('pointerdown', (event) => (input = event.pointerType), {
    capture: true,
    passive: true,
  })
  addEventListener('keydown', () => (input = 'keyboard'), {
    capture: true,
    passive: true,
  })
}

/** The pointer last pressed, or `keyboard` when a key came after it. */
export function lastInput() {
  return input
}

/** Whether a sheet opened after `input` keeps focus on its first control. */
export function startsOnControl(input: string) {
  return input !== 'touch' && input !== 'pen'
}

const TEXT = new Set([
  'text',
  'search',
  'url',
  'email',
  'tel',
  'password',
  'number',
])

/** A field there to be typed in, which keeps focus on any input. */
export function isTextField(el: Element | null) {
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled
  return (
    el instanceof HTMLInputElement &&
    !el.readOnly &&
    !el.disabled &&
    TEXT.has(el.type)
  )
}

/** A field or an editable region, which takes the keyboard. */
export function isEditable(el: Element | null): el is HTMLElement {
  return (
    isTextField(el) ||
    (el instanceof HTMLElement &&
      el.matches(
        '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
      ))
  )
}

const IOS = /iPhone|iPad|iPod/
const MAC = /Macintosh/
/**
 * Safari on an iPhone or an iPad, and every web view there (Telegram's): an
 * iPad's Safari asks for the desktop site, as a Mac with a touch screen.
 */
export function isIOS(
  nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator,
) {
  return (
    IOS.test(nav.userAgent) ||
    (MAC.test(nav.userAgent) && nav.maxTouchPoints > 1)
  )
}

/** Less than this off the window's bottom is a web view's own bars. */
const KEYBOARD = 100

/**
 * The on-screen keyboard: whether it is up, and how far a card standing on
 * the window's bottom edge goes up to sit on it. That is the height it
 * takes from the window less what the visible part has been scrolled down
 * by (`offsetTop`, which moves the keyboard's top down the page as much).
 */
export function keyboard(
  viewport:
    | Pick<VisualViewport, 'height' | 'offsetTop'>
    | null
    | undefined = visualViewport,
  height = innerHeight,
) {
  const covered = viewport ? height - viewport.height : 0
  if (!viewport || covered <= KEYBOARD) return { up: false, lift: 0 }
  return {
    up: true,
    lift: Math.round(Math.max(0, covered - Math.max(0, viewport.offsetTop))),
  }
}

/** Fields up above the screen, until the next frame. */
const away = new WeakSet<HTMLElement>()

/**
 * Moves `el` 2000px above the screen until the next frame, with no
 * transition: iOS measures a field as it takes focus to scroll it into
 * view, and finds it where nothing can be scrolled to. Back before the
 * frame is drawn, so it is never seen there.
 */
export function teleport(el: HTMLElement) {
  if (away.has(el)) return
  away.add(el)
  const { style } = el
  const kept = (['transition', 'transform'] as const).map(
    (name) =>
      [
        name,
        style.getPropertyValue(name),
        style.getPropertyPriority(name),
      ] as const,
  )
  style.setProperty('transition', 'none', 'important')
  style.setProperty('transform', 'translate3d(0, -2000px, 0)', 'important')
  requestAnimationFrame(() => {
    away.delete(el)
    for (const [name, value, priority] of kept)
      if (value) style.setProperty(name, value, priority)
      else style.removeProperty(name)
  })
}

/** Focuses `el` without iOS scrolling anything to show it (`teleport`). */
export function focusInPlace(el: HTMLElement) {
  teleport(el)
  el.focus({ preventScroll: true })
}

/** What a field's keyboard is made of, for the stand-in to raise the same. */
const KEYBOARD_ATTRIBUTES = [
  'type',
  'inputmode',
  'enterkeyhint',
  'autocapitalize',
  'autocorrect',
  'autocomplete',
  'spellcheck',
  'lang',
]
/** Time for the card to rise on the keyboard (SheetDialog, 250ms). */
const RISE = 280
/** The longest a stand-in keeps focus, keyboard or not (an iPad's own). */
const STAND_IN = 1000
/** A finger moving further than this was not a tap. */
const TAP = 10

/** The field a tap on `target` in `dialog` is for, itself or its label's. */
function fieldAt(target: EventTarget | null, dialog: HTMLElement) {
  if (!(target instanceof Element) || target.closest('dialog') !== dialog)
    return
  const own = target.closest('input, textarea, [contenteditable]')
  const field = own ?? target.closest('label')?.control ?? null
  if (isEditable(field)) return field
}

/** Puts what was typed in the stand-in at the end of `field`, as typed. */
function carry(field: HTMLElement, text: string) {
  if (
    !text ||
    (!(field instanceof HTMLInputElement) &&
      !(field instanceof HTMLTextAreaElement))
  )
    return
  const end = field.value.length
  try {
    field.setRangeText(text, end, end, 'end')
  } catch {
    // Email and number fields have no selection to insert at.
    field.value += text
  }
  field.dispatchEvent(
    new InputEvent('input', {
      bubbles: true,
      inputType: 'insertText',
      data: text,
    }),
  )
}

/**
 * Raises `field`'s keyboard from a 1px input at the top of the screen,
 * where iOS has nothing to scroll to show it, then hands focus and anything
 * typed meanwhile to `field` once the keyboard is up and the card has risen
 * on it, or after a while in any case. Nothing if focus has gone elsewhere
 * by then. Returns the undo.
 */
export function standIn(field: HTMLElement, dialog: HTMLElement) {
  const proxy = document.createElement('input')
  for (const name of KEYBOARD_ATTRIBUTES) {
    const value = field.getAttribute(name)
    if (value !== null) proxy.setAttribute(name, value)
  }
  proxy.dataset.standIn = ''
  proxy.tabIndex = -1
  proxy.setAttribute('aria-hidden', 'true')
  // At the top of what is shown, wherever the sheet is.
  const viewport = visualViewport
  const top =
    Math.max(0, viewport?.offsetTop ?? 0) - dialog.getBoundingClientRect().top
  proxy.style.cssText = `position: absolute; top: calc(${top}px + env(safe-area-inset-top, 0px)); left: 0; width: 1px; height: 1px; margin: 0; padding: 0; border: 0; opacity: 0; font-size: 16px; pointer-events: none;`
  dialog.append(proxy)
  proxy.focus({ preventScroll: true })

  let rising: ReturnType<typeof setTimeout> | undefined
  const resized = () => {
    if (rising === undefined && keyboard().up)
      rising = setTimeout(handOff, RISE)
  }
  const fallback = setTimeout(handOff, STAND_IN)
  function stop() {
    clearTimeout(rising)
    clearTimeout(fallback)
    viewport?.removeEventListener('resize', resized)
    proxy.removeEventListener('blur', stop)
    proxy.remove()
  }
  function handOff() {
    const text = proxy.value
    const kept = dialog.isConnected && document.activeElement === proxy
    proxy.removeEventListener('blur', stop)
    if (kept && field.isConnected) {
      focusInPlace(field)
      carry(field, text)
    }
    stop()
  }
  viewport?.addEventListener('resize', resized)
  // Focus gone elsewhere (another tap, the sheet closed): nothing to hand.
  proxy.addEventListener('blur', stop)
  return stop
}

/**
 * On iOS, keeps the text fields in `dialog` from scrolling the page behind
 * as they take focus. A tap on a field (or its label) not focused yet is
 * taken from Safari: with the keyboard up already the field takes focus in
 * place, and with it down a stand-in raises it first (`standIn`). Focus
 * arriving any other way (the keyboard's ‹ ›, a script) is moved away for
 * the moment it is measured. Returns the undo.
 */
export function guardFocus(dialog: HTMLElement) {
  let down: { x: number; y: number } | undefined
  let pending: (() => void) | undefined
  const start = (event: TouchEvent) => {
    const touch = event.touches[0]
    down =
      event.touches.length === 1 && touch
        ? { x: touch.clientX, y: touch.clientY }
        : undefined
  }
  const end = (event: TouchEvent) => {
    const from = down
    down = undefined
    const touch = event.changedTouches[0]
    if (!from || !touch || !event.cancelable || event.touches.length) return
    if (Math.hypot(touch.clientX - from.x, touch.clientY - from.y) > TAP) return
    const field = fieldAt(event.target, dialog)
    if (!field || field === document.activeElement) return
    event.preventDefault()
    pending?.()
    pending = undefined
    if (keyboard().up || isEditable(document.activeElement)) focusInPlace(field)
    else pending = standIn(field, dialog)
  }
  const focused = (event: FocusEvent) => {
    const target = event.target
    if (
      target instanceof HTMLElement &&
      !('standIn' in target.dataset) &&
      isEditable(target)
    )
      teleport(target)
  }
  dialog.addEventListener('touchstart', start, { passive: true })
  dialog.addEventListener('touchend', end, { passive: false })
  dialog.addEventListener('focus', focused, { capture: true })
  return () => {
    pending?.()
    dialog.removeEventListener('touchstart', start)
    dialog.removeEventListener('touchend', end)
    dialog.removeEventListener('focus', focused, { capture: true })
  }
}

/**
 * Notes on <html> whether the window shows a scrollbar that takes room (a
 * desktop's, not an overlay one), before the first sheet opens and the
 * root's `overflow: hidden` takes it away (style.css): its room is kept,
 * so the page does not move sideways.
 */
function noteScrollbar() {
  if (document.querySelector('dialog.sheet[open]')) return
  const root = document.documentElement
  if (innerWidth > root.clientWidth) root.dataset.scrollbar = ''
  else delete root.dataset.scrollbar
}

/**
 * Opens `dialog` as a modal, with focus where the last input wants it, on
 * top of any open already (sheet-stack.ts). On iOS a text field
 * `showModal` focuses takes it in place (`teleport`).
 */
export function showSheet(
  dialog: HTMLDialogElement | null | undefined,
  from = input,
  ios = isIOS(),
) {
  if (!dialog) return
  noteScrollbar()
  const focused = (event: FocusEvent) => {
    if (isEditable(event.target as Element | null))
      teleport(event.target as HTMLElement)
  }
  if (ios) dialog.addEventListener('focus', focused, { capture: true })
  try {
    dialog.showModal()
  } finally {
    if (ios) dialog.removeEventListener('focus', focused, { capture: true })
  }
  stackSheet(dialog)
  if (startsOnControl(from) || isTextField(document.activeElement)) return
  // Focusable by script only, and never ringed (style.css).
  if (!dialog.hasAttribute('tabindex')) dialog.tabIndex = -1
  dialog.focus({ preventScroll: true })
}
