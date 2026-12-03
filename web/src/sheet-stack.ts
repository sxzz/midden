/**
 * The sheets and dialogs open over one another (`showSheet`), the last on
 * top. Each one under another is marked `data-covered`, which a phone's
 * card shows by stepping back (SheetDialog), as iOS's sheets do under the
 * one presented over them; the mark goes as the one over it closes.
 */
const stack: HTMLDialogElement[] = []
const watched = new WeakSet<HTMLDialogElement>()

/** Marks each sheet under another, after dropping those closed or gone. */
function restack() {
  for (let i = stack.length - 1; i >= 0; i--)
    if (!stack[i]!.open || !stack[i]!.isConnected) {
      delete stack[i]!.dataset.covered
      stack.splice(i, 1)
    }
  stack.forEach((dialog, i) => {
    if (i < stack.length - 1) dialog.dataset.covered = ''
    else delete dialog.dataset.covered
  })
}

/** Puts `dialog`, just opened, on top of the sheets open under it. */
export function stackSheet(dialog: HTMLDialogElement) {
  const at = stack.indexOf(dialog)
  if (at !== -1) stack.splice(at, 1)
  stack.push(dialog)
  if (!watched.has(dialog)) {
    watched.add(dialog)
    dialog.addEventListener('close', restack)
  }
  restack()
}

/**
 * Takes `dialog` off, as it goes away open (unmounted with its component,
 * which fires no `close`).
 */
export function unstackSheet(dialog: HTMLDialogElement) {
  const at = stack.indexOf(dialog)
  if (at === -1) return
  stack.splice(at, 1)
  delete dialog.dataset.covered
  restack()
}
