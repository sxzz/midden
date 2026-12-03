import { afterEach, describe, expect, it } from 'vitest'
import { stackSheet, unstackSheet } from './sheet-stack'

afterEach(() => document.body.replaceChildren())

/** An open dialog in the document; jsdom has no modal ones. */
function opened() {
  const dialog = document.createElement('dialog')
  document.body.append(dialog)
  dialog.open = true
  stackSheet(dialog)
  return dialog
}

function closed(dialog: HTMLDialogElement) {
  dialog.open = false
  dialog.dispatchEvent(new Event('close'))
}

describe('stackSheet', () => {
  it('marks each sheet under another as covered, until that one closes', () => {
    const card = opened()
    expect('covered' in card.dataset).toBe(false)
    const confirm = opened()
    expect('covered' in card.dataset).toBe(true)
    expect('covered' in confirm.dataset).toBe(false)
    const third = opened()
    expect('covered' in confirm.dataset).toBe(true)
    closed(third)
    expect('covered' in confirm.dataset).toBe(false)
    expect('covered' in card.dataset).toBe(true)
    closed(confirm)
    expect('covered' in card.dataset).toBe(false)
    closed(card)
  })

  it('uncovers the one under a sheet that goes away open', () => {
    const card = opened()
    const inner = opened()
    expect('covered' in card.dataset).toBe(true)
    inner.remove()
    unstackSheet(inner)
    expect('covered' in card.dataset).toBe(false)
    closed(card)
  })

  it('puts a sheet opened again back on top', () => {
    const a = opened()
    const b = opened()
    stackSheet(a)
    expect('covered' in b.dataset).toBe(true)
    expect('covered' in a.dataset).toBe(false)
    closed(a)
    closed(b)
  })
})
