import { defineComponent, h, type Component, type PropType } from 'vue'
import { provideEntry } from '../../entry-state'

/**
 * The frame of one page of history in the page cache: it shows the view
 * (`is`, with the attributes and slots given) and tells everything inside
 * which entry of history it is shown for (entry-state), also what mounts
 * after another page took its place on screen. Keyed by the page, so each
 * page has a view of its own, kept as it was left; a frame in the cache
 * keeps the entry it was last shown for.
 *
 * The view's props come in as attributes rather than in a slot: a slot
 * would be read again by a frame left in the cache whenever they change,
 * handing the page shown now's props to the view of another.
 */
export const EntryPage = defineComponent({
  name: 'EntryPage',
  inheritAttrs: false,
  props: {
    /** The entry shown; none for a view shared by several pages (Settings). */
    entry: { type: String, default: undefined },
    is: { type: [Object, Function] as PropType<Component>, required: true },
  },
  setup(props, { attrs, slots }) {
    // Without one, what is inside belongs to the entry shown as it mounts.
    if (props.entry) provideEntry(() => props.entry!)
    return () => h(props.is, attrs, slots)
  },
})
