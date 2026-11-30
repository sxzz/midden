import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  guardFocus,
  isIOS,
  isTextField,
  keyboard,
  lastInput,
  showSheet,
  startsOnControl,
  teleport,
  trackInput,
} from './sheet-focus'

beforeEach(() => {
  // jsdom has no modal dialogs; this one focuses the first control, as
  // browsers do.
  HTMLDialogElement.prototype.showModal = vi.fn(function (
    this: HTMLDialogElement,
  ) {
    this.open = true
    this.querySelector<HTMLElement>('button, input, textarea')?.focus()
  })
})
afterEach(() => document.body.replaceChildren())

function sheet(html: string) {
  const dialog = document.createElement('dialog')
  dialog.innerHTML = html
  document.body.append(dialog)
  return dialog
}
function press(pointerType: string) {
  const event = new Event('pointerdown', { bubbles: true })
  Object.defineProperty(event, 'pointerType', { value: pointerType })
  document.body.dispatchEvent(event)
}

describe('startsOnControl', () => {
  it('starts on the first control except after a finger or a pen', () => {
    expect(startsOnControl('keyboard')).toBe(true)
    expect(startsOnControl('mouse')).toBe(true)
    // Opened with nothing pressed yet, from the address (?dialog=accounts).
    expect(startsOnControl('')).toBe(true)
    expect(startsOnControl('touch')).toBe(false)
    expect(startsOnControl('pen')).toBe(false)
  })
})

describe('isTextField', () => {
  it('is a field to type in', () => {
    const make = (html: string) => {
      const box = document.createElement('div')
      box.innerHTML = html
      return box.firstElementChild
    }
    expect(isTextField(make('<input>'))).toBe(true)
    expect(isTextField(make('<input type="search">'))).toBe(true)
    expect(isTextField(make('<textarea></textarea>'))).toBe(true)
    // A link shown to copy is not typed in.
    expect(isTextField(make('<input readonly>'))).toBe(false)
    expect(isTextField(make('<input type="checkbox">'))).toBe(false)
    expect(isTextField(make('<button>删除</button>'))).toBe(false)
    expect(isTextField(null)).toBe(false)
  })
})

describe('showSheet', () => {
  it('holds focus itself when a finger or a pen opened it', () => {
    for (const from of ['touch', 'pen']) {
      const dialog = sheet('<button class="destructive">删除</button>')
      showSheet(dialog, from)
      expect(dialog.open).toBe(true)
      expect(document.activeElement).toBe(dialog)
      expect(dialog.getAttribute('tabindex')).toBe('-1')
      dialog.remove()
    }
  })

  it('starts on the first control from the keyboard or a mouse', () => {
    for (const from of ['keyboard', 'mouse', '']) {
      const dialog = sheet('<button>删除</button>')
      showSheet(dialog, from)
      expect(document.activeElement).toBe(dialog.querySelector('button'))
      dialog.remove()
    }
  })

  it('leaves a text field first in the sheet focused, to type in', () => {
    const dialog = sheet('<input aria-label="名称"><button>保存</button>')
    showSheet(dialog, 'touch')
    expect(document.activeElement).toBe(dialog.querySelector('input'))
  })

  it('goes by what was used last', () => {
    trackInput()
    press('touch')
    expect(lastInput()).toBe('touch')
    const touched = sheet('<button>删除</button>')
    showSheet(touched)
    expect(document.activeElement).toBe(touched)

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    )
    expect(lastInput()).toBe('keyboard')
    const keyed = sheet('<button>删除</button>')
    showSheet(keyed)
    expect(document.activeElement).toBe(keyed.querySelector('button'))

    press('mouse')
    expect(lastInput()).toBe('mouse')
  })
})

it('notes a scrollbar taking room before the first sheet opens, not under one', () => {
  const root = document.documentElement
  const width = (value: number) =>
    Object.defineProperty(root, 'clientWidth', {
      configurable: true,
      value,
    })
  const sheet = () => {
    const dialog = document.createElement('dialog')
    dialog.className = 'sheet'
    document.body.append(dialog)
    return dialog
  }
  width(innerWidth - 15)
  showSheet(sheet())
  expect('scrollbar' in root.dataset).toBe(true)
  // Under the open sheet the scrollbar is gone, which says nothing.
  width(innerWidth)
  showSheet(sheet())
  expect('scrollbar' in root.dataset).toBe(true)
  document.body.replaceChildren()
  showSheet(sheet())
  expect('scrollbar' in root.dataset).toBe(false)
  Reflect.deleteProperty(root, 'clientWidth')
})

describe('on iOS', () => {
  /** The frames to come, run by `frame`. */
  let frames: FrameRequestCallback[] = []
  const frame = () => {
    const due = frames
    frames = []
    for (const callback of due) callback(0)
  }
  beforeEach(() => {
    frames = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      frames.push(callback),
    )
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // jsdom has none; a browser always does.
    vi.stubGlobal('visualViewport', undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const away = (el: HTMLElement) =>
    el.style.getPropertyValue('transform').includes('-2000px')
  /** An open sheet, whose fields can take focus. */
  function opened(html: string) {
    const dialog = sheet(html)
    dialog.open = true
    return dialog
  }

  /** A visual viewport `covered` px short of the window, keyboard or not. */
  function viewport(covered: number) {
    const target = new EventTarget()
    const view = Object.assign(target, {
      height: innerHeight - covered,
      offsetTop: 0,
    })
    vi.stubGlobal('visualViewport', view)
    return view
  }

  /** A tap at `target`, its finger moving `moved` px; whether it was taken. */
  function tap(target: Element, moved = 0) {
    const touch = (type: string, y: number, touches: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      const point = [{ clientX: 50, clientY: y }]
      Object.defineProperties(event, {
        touches: { value: touches ? point : [] },
        changedTouches: { value: point },
      })
      target.dispatchEvent(event)
      return event.defaultPrevented
    }
    touch('touchstart', 100, 1)
    return touch('touchend', 100 + moved, 0)
  }

  it('is an iPhone, an iPad or an iPad asking for the desktop site', () => {
    const on = (userAgent: string, maxTouchPoints = 5) =>
      isIOS({ userAgent, maxTouchPoints })
    expect(on('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe(
      true,
    )
    expect(on('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)')).toBe(true)
    expect(on('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe(true)
    expect(on('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe(false)
    expect(on('Mozilla/5.0 (Linux; Android 15; Pixel 9)')).toBe(false)
  })

  it('tells the keyboard from a web view’s bars, and how far a card rises', () => {
    expect(keyboard(null)).toEqual({ up: false, lift: 0 })
    expect(keyboard({ height: 800, offsetTop: 0 }, 844)).toEqual({
      up: false,
      lift: 0,
    })
    expect(keyboard({ height: 508, offsetTop: 0 }, 844)).toEqual({
      up: true,
      lift: 336,
    })
    // Scrolled down by iOS all the same: the keyboard's top is as far down.
    expect(keyboard({ height: 508, offsetTop: 120 }, 844)).toEqual({
      up: true,
      lift: 216,
    })
  })

  it('moves a field away until the next frame, then puts its styles back', () => {
    const field = document.createElement('input')
    field.style.transform = 'scale(2)'
    teleport(field)
    expect(away(field)).toBe(true)
    expect(field.style.getPropertyPriority('transform')).toBe('important')
    expect(field.style.transition).toBe('none')
    // Twice in one frame is once.
    teleport(field)
    frame()
    expect(field.style.transform).toBe('scale(2)')
    expect(field.style.getPropertyPriority('transform')).toBe('')
    expect(field.style.transition).toBe('')
  })

  it('moves a field showModal focuses away, only on iOS', () => {
    const dialog = sheet('<input aria-label="名称"><button>保存</button>')
    const field = dialog.querySelector('input')!
    showSheet(dialog, 'touch', true)
    expect(document.activeElement).toBe(field)
    expect(away(field)).toBe(true)
    frame()
    expect(away(field)).toBe(false)
    dialog.remove()
    const other = sheet('<input aria-label="名称">')
    showSheet(other, 'touch', false)
    expect(away(other.querySelector('input')!)).toBe(false)
  })

  it('raises the keyboard from a stand-in on top, then hands it the field and what was typed', () => {
    const dialog = opened(
      '<label for="name">名称</label><input id="name" value="小">',
    )
    const field = dialog.querySelector('input')!
    const typed: string[] = []
    field.addEventListener('input', (event) =>
      typed.push((event as InputEvent).data ?? ''),
    )
    const view = viewport(0)
    const letGo = guardFocus(dialog)
    expect(tap(field)).toBe(true)
    const proxy = dialog.querySelector<HTMLInputElement>('[data-stand-in]')!
    expect(document.activeElement).toBe(proxy)
    expect(proxy.style.fontSize).toBe('16px')
    expect(proxy.style.opacity).toBe('0')
    proxy.value = '猫'
    // The keyboard comes up; the card rises on it, then the field takes over.
    view.height = innerHeight - 336
    view.dispatchEvent(new Event('resize'))
    vi.advanceTimersByTime(200)
    expect(document.activeElement).toBe(proxy)
    vi.advanceTimersByTime(100)
    expect(document.activeElement).toBe(field)
    expect(away(field)).toBe(true)
    expect(field.value).toBe('小猫')
    expect(typed).toEqual(['猫'])
    expect(dialog.querySelector('[data-stand-in]')).toBeNull()
    frame()

    // With the keyboard up, another field takes focus in place at once.
    const other = document.createElement('textarea')
    dialog.append(other)
    expect(tap(other)).toBe(true)
    expect(document.activeElement).toBe(other)
    expect(away(other)).toBe(true)
    expect(dialog.querySelector('[data-stand-in]')).toBeNull()
    letGo()
  })

  it('hands over after a while with no keyboard, from a label too', () => {
    const dialog = opened('<label for="name">名称</label><input id="name">')
    const field = dialog.querySelector('input')!
    const letGo = guardFocus(dialog)
    expect(tap(dialog.querySelector('label')!)).toBe(true)
    expect(document.activeElement).toHaveProperty('dataset.standIn', '')
    vi.advanceTimersByTime(1000)
    expect(document.activeElement).toBe(field)
    letGo()
  })

  it('leaves a scroll, a focused field and what is not a field alone', () => {
    const dialog = opened('<input aria-label="名称"><button>保存</button>')
    const field = dialog.querySelector('input')!
    const letGo = guardFocus(dialog)
    expect(tap(field, 30)).toBe(false)
    expect(tap(dialog.querySelector('button')!)).toBe(false)
    field.focus()
    frame()
    expect(tap(field)).toBe(false)
    expect(dialog.querySelector('[data-stand-in]')).toBeNull()
    letGo()
  })

  it('drops the stand-in when focus goes elsewhere before it hands over', () => {
    const dialog = opened('<input aria-label="名称"><button>保存</button>')
    const field = dialog.querySelector('input')!
    const letGo = guardFocus(dialog)
    tap(field)
    dialog.querySelector('button')!.focus()
    expect(dialog.querySelector('[data-stand-in]')).toBeNull()
    vi.advanceTimersByTime(1000)
    expect(document.activeElement).not.toBe(field)
    letGo()
  })

  it('moves a field focused any other way away for the moment', () => {
    const dialog = opened('<input aria-label="名称">')
    const field = dialog.querySelector('input')!
    const letGo = guardFocus(dialog)
    field.focus()
    expect(away(field)).toBe(true)
    frame()
    letGo()
    field.blur()
    field.focus()
    expect(away(field)).toBe(false)
  })
})
