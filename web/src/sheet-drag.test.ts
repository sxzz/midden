import { describe, expect, it } from 'vitest'
import {
  dismisses,
  dragDecision,
  holdTouches,
  pans,
  resisted,
  scrolledWithin,
} from './sheet-drag'

describe('dragDecision', () => {
  it('waits until the finger has moved past the slop', () => {
    expect(dragDecision(0, 0)).toBeUndefined()
    expect(dragDecision(3, 8)).toBeUndefined()
    expect(dragDecision(-8, -8)).toBeUndefined()
  })
  it('drags for a move mostly down', () => {
    expect(dragDecision(0, 9)).toBe(true)
    expect(dragDecision(-6, 12)).toBe(true)
  })
  it('leaves sideways and upward moves to the content', () => {
    expect(dragDecision(9, 2)).toBe(false)
    expect(dragDecision(-12, 10)).toBe(false)
    expect(dragDecision(0, -9)).toBe(false)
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
    body.append(row, field)
    root.append(body)
    document.body.append(root)
    return { root, body, row, field }
  }
  it('lets a finger move what scrolls with room to, or has gestures of its own', () => {
    const { root, body, row, field } = sheet()
    expect(pans(row, root)).toBe(false)
    expect(pans(root, root)).toBe(false)
    expect(pans(field, root)).toBe(true)
    sized(body, 900, 400)
    expect(pans(row, root)).toBe(true)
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
