<script setup vapor lang="ts">
import CustomEmoji from './CustomEmoji.vue'
import TightText from './TightText.vue'
import type { RichPart, TextStyle } from '../../rich-text'
// Text with its links (richText): an address, a mention or a hashtag is a
// link, another site's in a new tab; the app's own go through the router
// (followInternalLink). Mentions and hashtags stay tight, as TightText keeps
// the rest. Where the text has formatting of its own (a Telegram post's),
// each part is set as it says; a custom emoji shows as its own image, and
// plain emoji a little larger.
defineProps<{ parts: RichPart[] }>()
const MONO =
  'rounded-sm bg-fill px-1 text-[0.92em] [font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace]'
const STYLE: Record<TextStyle, string> = {
  bold: 'font-semibold',
  italic: 'italic',
  underline: 'underline',
  strike: 'line-through',
  // Hidden until pointed at or focused, as Telegram hides it until tapped.
  spoiler:
    'spoiler cursor-pointer rounded-sm bg-fill text-transparent [transition:color_160ms_ease] hover:text-inherit focus:text-inherit active:text-inherit motion-reduce:transition-none',
  code: MONO,
  pre: MONO,
  // A line down the left of every line the quote runs over.
  blockquote:
    'border-l-2 border-l-solid border-l-separator pl-2 text-subtle [-webkit-box-decoration-break:clone] [box-decoration-break:clone]',
}
function styleOf(part: RichPart) {
  const styles = part.styles
  if (!styles) return
  const classes = styles.map((style) => STYLE[style])
  // Both lines at once: each utility alone would replace the other.
  if (styles.includes('underline') && styles.includes('strike'))
    classes.push('[text-decoration-line:underline_line-through]')
  return classes.join(' ')
}
const hides = (part: RichPart) => part.styles?.includes('spoiler')
// The system font draws emoji small beside the text: a run of them is set
// at 1.2em, a custom emoji's size (CustomEmoji), on a line height of none,
// so the line keeps its height, and lowered 0.05em: its centre then sits
// on the text's digits' and characters' (within half a pixel at 16px and
// 20px). Its glyph reaches a little below the line; a list row's clamp
// allows for that (CollectionRow).
const PICTOGRAPH = 'pictograph text-[1.2em] leading-[0] align-[-0.05em]'
</script>

<template>
  <template v-for="(part, index) in parts" :key="index"
    ><a
      v-if="part.href"
      class="rich-link text-link no-underline [overflow-wrap:anywhere] focus-visible:(outline-offset-1 rounded-[0.1875rem]) hover:underline"
      :class="[{ tight: part.kind !== 'url' }, styleOf(part)]"
      :href="part.href"
      :target="part.external ? '_blank' : undefined"
      :rel="part.external ? 'noopener noreferrer' : undefined"
      ><mark v-if="part.mark">{{ part.text }}</mark
      ><template v-else>{{ part.text }}</template></a
    ><CustomEmoji
      v-else-if="part.emoji"
      :emoji="part.emoji"
      :alt="part.text" /><span
      v-else-if="part.pictograph"
      :class="[PICTOGRAPH, styleOf(part)]"
      :tabindex="hides(part) ? 0 : undefined"
      ><mark v-if="part.mark">{{ part.text }}</mark
      ><template v-else>{{ part.text }}</template></span
    ><mark v-else-if="part.mark" :class="styleOf(part)"
      ><TightText :text="part.text" /></mark
    ><span
      v-else-if="part.styles"
      :class="styleOf(part)"
      :tabindex="hides(part) ? 0 : undefined"
      ><TightText :text="part.text" /></span
    ><TightText v-else :text="part.text"
  /></template>
</template>
