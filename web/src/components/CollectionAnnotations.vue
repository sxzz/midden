<script setup vapor lang="ts">
import {
  computed,
  onBeforeUnmount,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'
import { useRouter } from 'vue-router'
import { call, client, errorText, type Tag } from '../api'
import { useDelayedFlag } from '../composables/useDelayedFlag'
import { toastFailure } from '../composables/useToast'
import { composing } from '../composing'
import { useEntryState } from '../entry-state'
import ChevronIcon from './ui/ChevronIcon.vue'
import Spinner from './ui/Spinner.vue'
import TagChips from './ui/TagChips.vue'
const props = defineProps<{
  id: string
  /** In a sheet of its own (a list row's ⋯): open, with no fold. */
  unfolded?: boolean
  /** Start folded: everywhere but under a post on its own page. */
  folded?: boolean
}>()
const emit = defineEmits<{ saved: [] }>()
/** Matches the server's note limit; the counter appears near it. */
const noteLimit = 10000
const note = shallowRef('')
const selected = ref<string[]>([])
const tags = ref<Tag[]>([])
const name = shallowRef('')
const loading = shallowRef(true)
const error = shallowRef('')
const ready = shallowRef(false)
/** The note and the tags save themselves, each in its own requests and with
    its own confirmed baseline, so neither answer may overwrite the other's
    editing state. What the reader sees is one state for the section: both
    apply at once, show one progress while either saves, and on failure
    roll back with a toast. */
const noteSaving = shallowRef(false)
const storedNote = shallowRef('')
const tagsSaving = shallowRef(false)
/** Keyed by tag *name*, the only identity both sides agree on: a tag created
    here carries a local draft id until the server answers with a real one. */
const storedTags = shallowRef('')
const tagKey = (names: string[]) => JSON.stringify([...names].sort())
const chosen = () =>
  tags.value
    .filter((tag) => selected.value.includes(tag.id))
    .map((tag) => tag.name)
const noteDirty = computed(() => ready.value && note.value !== storedNote.value)
const endpoint = client.collections[':id'].annotation
const patch = (json: { note?: string; tag_names?: string[] }) =>
  call(endpoint.$patch({ param: { id: props.id }, json }))
// Progress shows only for a save that takes a while, and then long enough to
// read, so a quick one does not flash.
const busy = useDelayedFlag(() => noteSaving.value || tagsSaving.value)
/**
 * Open under a post, so the note and tags are there to read and edit, and
 * folded elsewhere; folded, the toggle still says what it holds. The page of
 * history keeps how it was left.
 */
const open = useEntryState(`annotations:${props.id}`, !props.folded)
const summary = computed(() => {
  if (loading.value) return ''
  if (!ready.value) return '加载失败'
  const names = chosen()
  const parts = [storedNote.value.trim() && '有备注', names.join('、')]
  return parts.filter(Boolean).join(' · ') || '添加备注或标签'
})
/** A save in this visit confirmed what the section holds; cleared by the
    next edit of either. */
const saved = shallowRef(false)
/** How much room the note has left, once it nears the limit. */
const noteCount = computed(() =>
  note.value.length > noteLimit - 500
    ? `${note.value.length} / ${noteLimit}`
    : '',
)
const field = useTemplateRef<HTMLTextAreaElement>('noteField')
/** Grow the note with its content, so reading it back never means scrolling
    a four-line box. CSS keeps both a floor and a ceiling. */
function grow() {
  const el = field.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}
// `post` so the field is mounted and holds its new text before it is measured;
// a folded card has no height to measure, so it grows again when opened.
watch([ready, note, open], grow, { flush: 'post' })
let generation = 0
/** Latest tag edit still to be written, and whether a writer is draining it. */
let tagsQueued = false
let tagsWriting = false
/** The note writes itself once typing pauses this long, and at once when the
    field loses focus, the card folds, or the page goes elsewhere. */
const noteDelay = 600
let noteTimer: ReturnType<typeof setTimeout> | undefined
/** The note changed again while a save was in flight; write it after. */
let noteQueued = false
async function load() {
  const current = ++generation
  loading.value = true
  ready.value = false
  error.value = ''
  noteSaving.value = false
  tagsSaving.value = false
  // Another collection's queued edit must not be written against this one.
  tagsQueued = false
  tagsWriting = false
  clearTimeout(noteTimer)
  noteQueued = false
  saved.value = false
  try {
    const [annotation, available] = await Promise.all([
      call(endpoint.$get({ param: { id: props.id } })),
      call(client.tags.$get()),
    ])
    if (current !== generation) return
    name.value = ''
    note.value = annotation.note
    selected.value = annotation.tags.map((tag) => tag.id)
    tags.value = available
    storedNote.value = note.value
    storedTags.value = tagKey(annotation.tags.map((tag) => tag.name))
    ready.value = true
  } catch (e) {
    if (current === generation) error.value = errorText(e)
  } finally {
    if (current === generation) loading.value = false
  }
}
watch(() => props.id, load, { immediate: true })
function editTags(ids: string[]) {
  selected.value = ids
  saved.value = false
  queueTags()
}
/** Enter in the name creates it, unless it commits an input method's text. */
function enterTag(event: KeyboardEvent) {
  if (composing(event)) return
  event.preventDefault()
  createTag()
}
function createTag() {
  const wanted = name.value.trim()
  if (!ready.value || !wanted) return
  const tag = tags.value.find((item) => item.name === wanted) ?? {
    id: `draft:${wanted}`,
    name: wanted,
  }
  if (!tags.value.some((item) => item.id === tag.id)) tags.value.push(tag)
  if (!selected.value.includes(tag.id)) selected.value.push(tag.id)
  name.value = ''
  saved.value = false
  queueTags()
}
/** Record that the chips differ from the server and make sure exactly one
    writer is draining them: a burst of edits stays in order, and only the last
    one has to reach the server. */
function queueTags() {
  if (!ready.value) return
  tagsQueued = true
  if (tagsWriting) return
  tagsWriting = true
  void writeTags()
}
async function writeTags() {
  const current = generation
  try {
    while (tagsQueued && current === generation) {
      tagsQueued = false
      if (tagKey(chosen()) === storedTags.value) break
      tagsSaving.value = true
      try {
        const annotation = await patch({ tag_names: chosen() })
        if (current !== generation) return
        // Record what the server now holds even when a newer edit is already
        // waiting: otherwise the next pass could read this write's own result
        // as the baseline and skip the write that puts the chips back.
        storedTags.value = tagKey(annotation.tags.map((tag) => tag.name))
        adopt(annotation.tags)
        // A newer edit already replaced what this request sent; its own write
        // reports.
        if (tagsQueued) continue
        // Settle on what the server holds; the same chips when it agreed.
        const names = annotation.tags.map((tag) => tag.name)
        selected.value = tags.value
          .filter((tag) => names.includes(tag.name))
          .map((tag) => tag.id)
        saved.value = !noteDirty.value && !noteSaving.value
        emit('saved')
      } catch (e) {
        if (current !== generation) return
        // Only report a failure that is still what the chips ask for; a newer
        // edit supersedes it, so keep draining rather than stopping here.
        if (tagsQueued) continue
        rollBack()
        toastFailure(e)
        return
      }
    }
  } finally {
    if (current === generation) {
      tagsWriting = false
      tagsSaving.value = false
    }
  }
}
/** The chips change the moment they are tapped and stay put once the server
    agrees: a tag created here only takes its real id, in place, so nothing
    reloads or blinks. A tag the server dropped as unused stays offered,
    unchosen, until the next visit; choosing it again recreates it by name. */
function adopt(saved: Tag[]) {
  for (const tag of saved) {
    const local = tags.value.find((item) => item.name === tag.name)
    if (!local) tags.value.push(tag)
    else if (local.id !== tag.id) {
      selected.value = selected.value.map((id) =>
        id === local.id ? tag.id : id,
      )
      local.id = tag.id
    }
  }
}
/** A failed write puts the chips back to what the server holds, and drops
    the tags created for it that never came to exist. */
function rollBack() {
  const names: string[] = JSON.parse(storedTags.value)
  tags.value = tags.value.filter(
    (tag) => !tag.id.startsWith('draft:') || names.includes(tag.name),
  )
  selected.value = tags.value
    .filter((tag) => names.includes(tag.name))
    .map((tag) => tag.id)
}
watch(note, () => {
  if (!noteDirty.value) return
  saved.value = false
  clearTimeout(noteTimer)
  noteTimer = setTimeout(saveNote, noteDelay)
})
/** Write the note now if it differs from the server. One save at a time: an
    edit made meanwhile is written as soon as the one in flight answers. */
async function saveNote() {
  clearTimeout(noteTimer)
  if (!noteDirty.value) return
  if (noteSaving.value) {
    noteQueued = true
    return
  }
  const current = generation
  noteSaving.value = true
  let sent = note.value
  let failed = false
  try {
    while (current === generation) {
      noteQueued = false
      sent = note.value
      if (sent === storedNote.value) break
      await patch({ note: sent })
      if (current !== generation) return
      // Confirm the note only. The chips may have been edited or written while
      // this was in flight, and this answer's tags can already be stale.
      storedNote.value = sent
      emit('saved')
      if (!noteQueued) break
    }
    saved.value = !noteDirty.value && !tagsSaving.value
  } catch (e) {
    if (current !== generation) return
    failed = true
    // Back to what the server holds, unless the reader typed on since: that
    // newer text is written in its turn, and only then can it fail.
    if (note.value === sent) note.value = storedNote.value
    toastFailure(e)
  } finally {
    if (current === generation) noteSaving.value = false
  }
  if (failed && noteDirty.value) {
    clearTimeout(noteTimer)
    noteTimer = setTimeout(saveNote, noteDelay)
  }
}
function toggle() {
  if (open.value) void saveNote()
  open.value = !open.value
}
// Leaving the page, or the app, writes what is still waiting for its pause.
function flush() {
  void saveNote()
}
const stopLeave = useRouter()?.beforeEach?.(flush)
addEventListener('pagehide', flush)
onBeforeUnmount(() => {
  stopLeave?.()
  removeEventListener('pagehide', flush)
  flush()
})
</script>

<template>
  <!-- Rows of the detail's action card rather than a card of its own. -->
  <!-- A hairline only below, parting it from the next row of the card. As the
       first row it has none above, and as the last none below: the card's
       edge already bounds it. -->
  <div
    class="annotations-block relative not-last:after:(bg-separator h-px content-empty bottom-0 left-inset right-0 absolute)"
  >
    <button
      v-if="!unfolded"
      type="button"
      class="toggle text-text px-inset py-2.75 text-left pressable flex gap-3 min-h-12 w-full items-center text-16 focus-visible:(outline-offset--2 rounded)"
      :class="{ 'with-state': busy || saved }"
      :aria-expanded="open"
      :aria-controls="`annotations-${id}`"
      @click="toggle"
    >
      <span class="title">我的整理</span>
      <span class="summary text-subtle text-right flex-1 min-w-0 truncate">{{
        summary
      }}</span>
      <ChevronIcon :open="open" />
    </button>
    <!-- The section's one save state, for the note and the tags alike: in
         the toggle's row, beside it rather than in it, where a button's
         content would not be announced. -->
    <p
      v-if="!unfolded"
      class="state text-subtle m-0 flex h-12 w-11 pointer-events-none whitespace-nowrap items-center right-[calc(var(--inset)+1.5rem+0.75rem)] top-0 justify-end absolute text-13"
      role="status"
    >
      <Spinner
        v-if="busy"
        class="!border-[1.5px] !size-3.5"
        label="正在保存"
      /><template v-else-if="saved">已保存</template>
    </p>
    <form
      v-show="open"
      :id="`annotations-${id}`"
      class="annotations relative before:(bg-separator h-px content-empty left-inset right-0 top-0 absolute)"
      @submit.prevent
    >
      <!-- One placeholder for the whole section, not one per part. -->
      <div
        v-if="loading"
        class="placeholder skeleton-delayed px-inset py-4"
        role="status"
        aria-label="正在加载我的整理"
        aria-busy="true"
      >
        <!-- About the note, the chips and the new tag's pill together. -->
        <span class="skeleton rounded-xl h-44 block" aria-hidden="true" />
      </div>
      <div v-else-if="!ready" class="px-inset pb-3.5 pt-4">
        <p class="text-destructive leading-[1.5] m-0 text-13" role="alert">
          {{ error }}
        </p>
        <button
          type="button"
          class="text-link font-medium mt-1 min-h-11 text-15"
          @click="load"
        >
          重试
        </button>
      </div>
      <div v-else class="min-w-0">
        <!-- The note is a filled field in the card, as the capture link
             field is (CaptureRecords). Its count sits in the field's
             corner, so it never moves the tags. Its own formatting
             context holds the field's margins, which the count is placed
             from and which would otherwise pass out over the hairline. -->
        <div class="flow-root relative">
          <textarea
            :id="`note-${id}`"
            ref="noteField"
            v-model="note"
            class="row-field note max-h-[55vh] resize-none overflow-y-auto"
            :class="noteCount && '!pb-6.5'"
            aria-label="备注"
            rows="3"
            :maxlength="noteLimit"
            placeholder="备注"
            @blur="saveNote"
          />
          <p
            v-if="noteCount"
            class="text-subtle leading-4.5 m-0 flex pointer-events-none items-center bottom-[1.125rem] right-[calc(var(--inset)+0.8125rem)] absolute text-12"
          >
            {{ noteCount }}
          </p>
        </div>
        <!-- No heading: the chips and the new tag's pill say what they are. -->
        <section class="field tags px-inset pb-4 pt-1 block relative">
          <TagChips
            v-if="tags.length"
            :model-value="selected"
            label="选择标签"
            :tags="tags"
            multiple
            @update:model-value="editTags"
          />
          <div
            class="ring-within mt-3.5 py-0 pl-3 pr-1 rounded-full bg-fill flex gap-1.5 items-center"
          >
            <span
              class="i-lucide-plus text-subtle flex-none size-4.25"
              aria-hidden="true"
            />
            <input
              v-model="name"
              class="border-0 bg-transparent flex-1 min-h-10 min-w-0 placeholder:text-subtle"
              aria-label="新标签名称"
              placeholder="新标签名称"
              maxlength="64"
              @keydown.enter="enterTag"
            /><button
              type="button"
              class="text-link font-medium px-2.5 flex-none min-h-10 text-15 disabled:(text-subtle opacity-100)"
              :disabled="!name.trim()"
              @click="createTag"
            >
              创建
            </button>
          </div>
        </section>
        <!-- In a sheet there is no toggle row to carry the save state. -->
        <p
          v-if="unfolded"
          class="text-subtle mx-inset mb-3 flex min-h-4.5 items-center justify-end text-12 -mt-2"
          role="status"
        >
          <Spinner
            v-if="busy"
            class="!border-[1.5px] !size-3.5"
            label="正在保存"
          /><template v-else-if="saved">已保存</template>
        </p>
      </div>
    </form>
  </div>
</template>

<style scoped>
/* The toggle's chevron, from another component, makes room for the save
   state in the slot the toggle opens beside it. */
.with-state :deep(.chevron) {
  margin-left: 3.5rem;
}
</style>
