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
 * Open by default, so the note and tags are there to read and edit; folded,
 * the toggle still says what it holds. The page of history keeps how it was
 * left.
 */
const open = useEntryState(`annotations:${props.id}`, true)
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
  <div class="annotations-block">
    <button
      v-if="!unfolded"
      type="button"
      class="toggle"
      :class="{ 'with-state': busy || saved }"
      :aria-expanded="open"
      :aria-controls="`annotations-${id}`"
      @click="toggle"
    >
      <span class="title">我的整理</span>
      <span class="summary">{{ summary }}</span>
      <ChevronIcon :open="open" />
    </button>
    <!-- The section's one save state, for the note and the tags alike: in
         the toggle's row, beside it rather than in it, where a button's
         content would not be announced. -->
    <p v-if="!unfolded" class="state" role="status">
      <Spinner v-if="busy" label="正在保存" /><template v-else-if="saved"
        >已保存</template
      >
    </p>
    <form
      v-show="open"
      :id="`annotations-${id}`"
      class="annotations"
      @submit.prevent
    >
      <!-- One placeholder for the whole section, not one per part. -->
      <div
        v-if="loading"
        class="placeholder skeleton-delayed"
        role="status"
        aria-label="正在加载我的整理"
        aria-busy="true"
      >
        <span class="skeleton section-block" aria-hidden="true" />
      </div>
      <div v-else-if="!ready" class="failed">
        <p class="message bad" role="alert">{{ error }}</p>
        <button type="button" class="retry" @click="load">重试</button>
      </div>
      <div v-else class="fields">
        <!-- The note is a row of the section itself, as the capture link
             field is (CaptureRecords): no box of its own. Its count sits in
             the corner, so it never moves the tags. -->
        <div class="note-box" :class="{ counted: noteCount }">
          <textarea
            :id="`note-${id}`"
            ref="noteField"
            v-model="note"
            class="note"
            aria-label="备注"
            rows="3"
            :maxlength="noteLimit"
            placeholder="备注"
            @blur="saveNote"
          />
          <p v-if="noteCount" class="note-status">{{ noteCount }}</p>
        </div>
        <!-- No heading: the chips and the new tag's pill say what they are. -->
        <section class="field tags">
          <TagChips
            v-if="tags.length"
            :model-value="selected"
            label="选择标签"
            :tags="tags"
            multiple
            @update:model-value="editTags"
          />
          <div class="create ring-within">
            <svg
              class="plus"
              viewBox="0 0 24 24"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            >
              <path d="M12 5.5v13M5.5 12h13" />
            </svg>
            <input
              v-model="name"
              class="create-field"
              aria-label="新标签名称"
              placeholder="新标签名称"
              maxlength="64"
              @keydown.enter="enterTag"
            /><button
              type="button"
              class="create-action"
              :disabled="!name.trim()"
              @click="createTag"
            >
              创建
            </button>
          </div>
        </section>
        <!-- In a sheet there is no toggle row to carry the save state. -->
        <p v-if="unfolded" class="sheet-state" role="status">
          <Spinner v-if="busy" label="正在保存" /><template v-else-if="saved"
            >已保存</template
          >
        </p>
      </div>
    </form>
  </div>
</template>

<style scoped>
/* A hairline only below, parting it from the next row of the card. As the
   first row it has none above, and as the last none below: the card's edge
   already bounds it. */
.annotations-block {
  position: relative;
}
.annotations-block:not(:last-child)::after {
  content: '';
  position: absolute;
  left: var(--inset);
  right: 0;
  bottom: 0;
  height: 1px;
  background: var(--separator);
}
.toggle {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 48px;
  padding: 11px var(--inset);
  color: var(--text);
  font-size: 16px;
  text-align: left;
}
/* A row of the card, which clips it: ringed inside, as round as the card. */
.toggle:focus-visible {
  outline-offset: -2px;
  border-radius: var(--radius);
}
.toggle:active {
  background: var(--fill);
}
.toggle .summary {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--subtle);
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Open, the fields hang under the toggle as rows of the same card. */
.annotations {
  position: relative;
}
.annotations::before {
  content: '';
  position: absolute;
  inset: 0 0 auto var(--inset);
  height: 1px;
  background: var(--separator);
}
.fields {
  min-width: 0;
}
/* Note and tags are one block under the toggle, with no line between them,
   and one save state in the toggle row. */
.field {
  position: relative;
  display: block;
  padding: 13px var(--inset) 16px;
}
.field.tags {
  padding-top: 4px;
}
/* As the capture link field (CaptureRecords): a row of the section, no
   fill or box of its own, 12px above and below its text and the rows'
   inset at the sides, so its text lines up with the toggle's title and the
   chips. Touch screens get 16px from style.css, so iOS does not zoom. */
.note {
  display: block;
  width: 100%;
  min-height: 96px;
  /* The note grows with its text; beyond half a screen it scrolls instead of
     pushing the tags out of reach. */
  max-height: 55vh;
  margin: 0;
  padding: 12px var(--inset);
  border: 0;
  border-radius: 0;
  background: none;
  color: var(--text);
  font: inherit;
  font-size: 15px;
  line-height: 1.55;
  resize: none;
  overflow-y: auto;
}
.note::placeholder {
  color: var(--subtle);
}
/* Ringed inside and as round as the section, as its rows: the section
   clips what goes past its edge. */
.note:focus-visible {
  outline-offset: -2px;
  border-radius: var(--radius);
}
.note-box {
  position: relative;
}
/* Room under the last line for the count in the corner. */
.note-box.counted .note {
  padding-bottom: 26px;
}
.note-status {
  position: absolute;
  right: var(--inset);
  bottom: 6px;
  display: flex;
  align-items: center;
  margin: 0;
  color: var(--subtle);
  font-size: 12px;
  line-height: 18px;
  pointer-events: none;
}
/* The save state sits over the toggle's row, in a slot the toggle opens
   between its summary and its chevron while there is something to say. */
.state {
  position: absolute;
  top: 0;
  right: calc(var(--inset) + 24px + 12px);
  display: flex;
  justify-content: flex-end;
  align-items: center;
  width: 44px;
  height: 48px;
  margin: 0;
  color: var(--subtle);
  font-size: 13px;
  white-space: nowrap;
  pointer-events: none;
}
.toggle.with-state :deep(.chevron) {
  margin-left: 56px;
}
.sheet-state {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  min-height: 18px;
  margin: -8px var(--inset) 12px;
  color: var(--subtle);
  font-size: 12px;
}
.state .spinner,
.sheet-state .spinner {
  width: 14px;
  height: 14px;
  border-width: 1.5px;
}
/* Creating a tag shares the chips' pill shape, so it reads as the next tag
   rather than a separate form. */
.create {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 14px;
  padding: 0 4px 0 12px;
  border-radius: 999px;
  background: var(--fill);
}
.plus {
  flex: none;
  width: 17px;
  height: 17px;
  color: var(--subtle);
}
.create-field {
  flex: 1;
  min-width: 0;
  min-height: 40px;
  border: 0;
  /* No border or fill of its own: the pill around it is the control, and
     rings while it has focus (.ring-within). */
  background: none;
  font: inherit;
}
.create-field::placeholder {
  color: var(--subtle);
}
.create-action {
  flex: none;
  min-height: 40px;
  padding: 0 10px;
  color: var(--link);
  font-size: 15px;
  font-weight: 500;
}
.create-action:disabled {
  color: var(--subtle);
  opacity: 1;
}
.failed {
  padding: 16px var(--inset) 14px;
}
.failed .message {
  margin: 0;
}
.retry {
  min-height: 44px;
  margin-top: 4px;
  color: var(--link);
  font-size: 15px;
  font-weight: 500;
}
.message {
  margin: 10px 0 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--subtle);
}
.message.bad {
  color: var(--destructive);
}
.placeholder {
  padding: 16px var(--inset);
}
.section-block {
  display: block;
  /* About the note, the chips and the new tag's pill together. */
  height: 176px;
  border-radius: 12px;
}
</style>
