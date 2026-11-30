import { describe, expect, it } from 'vitest'
import {
  dismisses,
  dragDecision,
  holdTouches,
  pans,
  resisted,
  rubberBand,
  scrolledWithin,
  scrollsFurther,
} from './sheet-drag'

describe('dragDecision', () => {
  it('waits until the finger has moved past the slop', () => {
    expect(dragDecision(0, 0)).toBeUndefined()
    expect(dragDecision(3, 8)).toBeUndefined()
    expect(dragDecision(-8, -8)).toBeUndefined()
  })
  it('drags for a move mostly down', () => {
    expect(dragDecision(0, 9)).toBe('down')
    expect(dragDecision(-6, 12)).toBe('down')
  })
  it('leaves sideways and upward moves to the content', () => {
    expect(dragDecision(9, 2)).toBe(false)
    expect(dragDecision(-12, 10)).toBe(false)
    expect(dragDecision(0, -9)).toBe(false)
  })
  it('drags up, or only up, where the sheet may go that way', () => {
    const both = { down: true, up: true }
    expect(dragDecision(0, -9, both)).toBe('up')
    expect(dragDecision(6, -12, both)).toBe('up')
    expect(dragDecision(0, 9, both)).toBe('down')
    expect(dragDecision(-12, -10, both)).toBe(false)
    const up = { down: false, up: true }
    expect(dragDecision(0, -9, up)).toBe('up')
    expect(dragDecision(0, 9, up)).toBe(false)
    expect(dragDecision(0, 4, up)).toBeUndefined()
  })
})

describe('rubberBand', () => {
  it('follows less and less, as iOS’s c = 0.55', () => {
    expect(rubberBand(0, 400)).toBe(0)
    expect(rubberBand(-20, 400)).toBe(0)
    // Nearly 0.55 of a short pull.
    expect(rubberBand(10, 400)).toBeCloseTo(5.43, 1)
    expect(rubberBand(200, 400)).toBeCloseTo((200 * 400 * 0.55) / 510)
    expect(rubberBand(400, 400) - rubberBand(200, 400)).toBeLessThan(
      rubberBand(200, 400),
    )
    // Never as far as the sheet is tall.
    expect(rubberBand(100_000, 400)).toBeLessThan(400)
  })
})

describe('dismisses', () => {
  it('closes past a quarter of the height, at most 120px', () => {
    expect(dismisses(99, 0, 400)).toBe(false)
    expect(dismisses(101, 0, 400)).toBe(true)
    expect(dismisses(119, 0, 800)).toBe(false)
    expect(dismisses(121, 0, 800)).toBe(true)
  })
  it('closes on a quick flick down, not on a tap’s jitter', () => {
    expect(dismisses(40, 0.8, 800)).toBe(true)
    expect(dismisses(10, 2, 800)).toBe(false)
    expect(dismisses(40, 0.2, 800)).toBe(false)
  })
})

it('resists a pull more and more', () => {
  expect(resisted(-10)).toBe(0)
  expect(resisted(40)).toBeLessThan(40)
  expect(resisted(400) - resisted(200)).toBeLessThan(resisted(200))
})

it('finds a scroller scrolled down between a target and the sheet', () => {
  const root = document.createElement('div')
  const list = document.createElement('div')
  const row = document.createElement('p')
  list.append(row)
  root.append(list)
  expect(scrolledWithin(row, root)).toBe(false)
  Object.defineProperty(list, 'scrollTop', { value: 30 })
  expect(scrolledWithin(row, root)).toBe(true)
})

it('finds a scroller with further to go between a target and the sheet', () => {
  const root = document.createElement('div')
  const list = document.createElement('div')
  const row = document.createElement('p')
  list.append(row)
  root.append(list)
  document.body.append(root)
  const at = (top: number) =>
    Object.defineProperties(list, {
      scrollHeight: { configurable: true, value: 900 },
      clientHeight: { configurable: true, value: 400 },
      scrollTop: { configurable: true, value: top },
    })
  at(0)
  // Taller than its box, but not a scroller.
  expect(scrollsFurther(row, root)).toBe(false)
  list.style.overflowY = 'auto'
  expect(scrollsFurther(row, root)).toBe(true)
  at(500)
  expect(scrollsFurther(row, root)).toBe(false)
  root.remove()
})

describe('pans', () => {
  const sized = (el: HTMLElement, scroll: number, client: number) => {
    Object.defineProperties(el, {
      scrollHeight: { value: scroll },
      clientHeight: { value: client },
    })
  }
  function sheet() {
    const root = document.createElement('dialog')
    const body = document.createElement('div')
    body.style.overflowY = 'auto'
    const row = document.createElement('p')
    const field = document.createElement('input')
    const slider = document.createElement('input')
    slider.type = 'range'
    const text = document.createElement('textarea')
    body.append(row, field, slider, text)
    root.append(body)
    document.body.append(root)
    return { root, body, row, field, slider, text }
  }
  it('lets a finger move what scrolls with room to, or has gestures of its own', () => {
    const { root, body, row, slider } = sheet()
    expect(pans(row, root)).toBe(false)
    expect(pans(root, root)).toBe(false)
    expect(pans(slider, root)).toBe(true)
    expect(pans(slider, root, 0, 20)).toBe(true)
    sized(body, 900, 400)
    expect(pans(row, root)).toBe(true)
    root.remove()
  })

  it('moves nothing up or down over a single-line field, its text sideways', () => {
    const { root, field } = sheet()
    expect(pans(field, root)).toBe(false)
    expect(pans(field, root, 2, 20)).toBe(false)
    expect(pans(field, root, 2, -20)).toBe(false)
    expect(pans(field, root, 20, 2)).toBe(true)
    root.remove()
  })

  it('lets a long text scroll, until its end', () => {
    const { root, text } = sheet()
    expect(pans(text, root, 0, -20)).toBe(false)
    sized(text, 300, 100)
    Object.defineProperty(text, 'scrollTop', { configurable: true, value: 0 })
    // Up scrolls it on; down, at its top, has nowhere to go.
    expect(pans(text, root, 0, -20)).toBe(true)
    expect(pans(text, root, 0, 20)).toBe(false)
    Object.defineProperty(text, 'scrollTop', { configurable: true, value: 200 })
    expect(pans(text, root, 0, -20)).toBe(false)
    expect(pans(text, root, 0, 20)).toBe(true)
    root.remove()
  })

  it('holds a move pushing the content past its end, by the way it goes', () => {
    const { root, body, row } = sheet()
    sized(body, 900, 400)
    const letGo = holdTouches(root)
    const touch = (type: string, y: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', {
        value: [{ clientX: 100, clientY: y }],
      })
      row.dispatchEvent(event)
      return event.defaultPrevented
    }
    // At the top: down is held, up scrolls.
    touch('touchstart', 300)
    expect(touch('touchmove', 320)).toBe(true)
    expect(touch('touchmove', 300)).toBe(false)
    // At the bottom: up is held, down scrolls.
    Object.defineProperty(body, 'scrollTop', { configurable: true, value: 500 })
    touch('touchstart', 300)
    expect(touch('touchmove', 280)).toBe(true)
    expect(touch('touchmove', 300)).toBe(false)
    letGo()
    root.remove()
  })

  it('holds the touches that would move nothing, the sheet’s own only', () => {
    const { root, body, row } = sheet()
    const inner = document.createElement('dialog')
    const innerRow = document.createElement('p')
    inner.append(innerRow)
    body.append(inner)
    const letGo = holdTouches(root)
    const move = (target: Element) => {
      const event = new Event('touchmove', { bubbles: true, cancelable: true })
      target.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(move(row)).toBe(true)
    expect(move(root)).toBe(true)
    // A sheet inside holds its own.
    expect(move(innerRow)).toBe(false)
    sized(body, 900, 400)
    expect(move(row)).toBe(false)
    letGo()
    root.remove()
  })
})
