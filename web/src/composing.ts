/**
 * Whether a key goes to an input method (Chinese, Japanese) composing
 * text, not to the page: choosing its candidates with the arrows, the
 * Enter or Space that commits them, the Esc that cancels them. Safari
 * sends the Enter that commits with `isComposing` false, but with the
 * keyCode 229 every browser gives a key the input method takes.
 */
export function composing(event: KeyboardEvent) {
  // keyCode is legacy, and 229 its one meaning still needed: `key` is
  // the plain Enter there.
  // eslint-disable-next-line unicorn/prefer-keyboard-event-key
  return event.isComposing || event.keyCode === 229
}
