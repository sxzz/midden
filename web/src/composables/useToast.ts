import { shallowRef } from 'vue'
import { errorText } from '../api'
import { haptic } from '../haptics'
/** The newest message; `id` changes on every call so repeats show again. */
export const toastState = shallowRef<{ id: number; text: string }>()
let timer: ReturnType<typeof setTimeout> | undefined
let next = 0
/** Show a short message at the bottom of the screen, near the controls. */
export function toast(text: string) {
  clearTimeout(timer)
  toastState.value = { id: ++next, text }
  timer = setTimeout(() => {
    toastState.value = undefined
  }, 3000)
}

/** An action failed: say why, with the error's feedback (haptics.ts). */
export function toastFailure(error: unknown) {
  haptic('error')
  toast(errorText(error))
}
