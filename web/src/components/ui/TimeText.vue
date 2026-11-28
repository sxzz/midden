<script setup vapor lang="ts">
import { computed } from 'vue'
import { useNow } from '../../composables/useNow'
import {
  isoTime,
  longDay,
  longTime,
  shortDay,
  shortTime,
  timeTitle,
  type TimeValue,
} from '../../time'

// A time on the page, as a <time> with its ISO value and, on hover, the time
// in full with its zone. Short forms read the app's shared clock, so 3分钟前
// moves on and 今天 turns into 昨天 at midnight.
const props = defineProps<{
  at: TimeValue
  /**
   * short: 今天03:29 (default); clock: 03:29, under a heading naming the
   * day; day: 今天, 11-27, for a value that has no time; long: 2026年11月29日
   * 03:29:12, and long-day: 2026年11月29日, for detail pages.
   */
  form?: 'short' | 'clock' | 'day' | 'long' | 'long-day'
  /** HH:mm:ss in the short forms. */
  seconds?: boolean
}>()

// Long forms never read the clock, so they never re-render with it.
const clock = useNow()
// The shared clock moves every 15 s; a time rendered in between reads the
// moment itself, so one just made never says 3秒后.
const now = () => {
  const shared = clock.value
  return Date.now() > +shared ? new Date() : shared
}
const form = computed(() => props.form ?? 'short')
const dayOnly = computed(
  () => form.value === 'day' || form.value === 'long-day',
)
const text = computed(() => {
  if (form.value === 'long') return longTime(props.at)
  if (form.value === 'long-day') return longDay(props.at)
  if (form.value === 'day') return shortDay(props.at, now())
  return shortTime(props.at, {
    now: now(),
    seconds: props.seconds,
    day: form.value !== 'clock',
  })
})
</script>

<template>
  <time v-if="text" :datetime="isoTime(at)" :title="timeTitle(at, dayOnly)">{{
    text
  }}</time>
</template>
