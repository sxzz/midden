import { useRouter } from 'vue-router'
import { call, client } from './api'
import { shareSlug } from './share'
import type { Ref } from 'vue'

// A link pasted into the library's search box: the post or account it
// names opens, as the bot's inline mode finds it (the server's
// `GET /v1/collections/by-link`, one resolver for both). A link the
// library lacks is searched as words, as any other text is, and the list
// says it is not saved (`CollectionFilters`).

/** A text that is one link and nothing else, as the server reads it. */
const LINK = /^https?:\/\/\S+$/i

export const isLink = (text: string) => LINK.test(text.trim())

/** Over a search of a link that names nothing saved. */
export const NOT_SAVED = '收藏库中没有这个链接的内容，以下是按文字搜索的结果'

/** The saved collection a link names, if any; none behind a share. */
export async function linkedCollection(
  text: string,
): Promise<string | undefined> {
  if (shareSlug.value || !isLink(text)) return undefined
  const { id } = await call(
    client.collections['by-link'].$get({ query: { q: text.trim() } }),
  )
  return id ?? undefined
}

/**
 * A search box's links: on Enter (`submit`) the page of what the box's
 * link names opens, else it searches as before, at once for anything that
 * is not one link; a paste that leaves one link in the box opens it at
 * once (`input`), and one not saved waits for Enter. Pushed, so Back
 * returns to the list it was pasted over.
 */
export function useLinkSearch(text: Ref<string>) {
  const router = useRouter()
  async function open(value: string): Promise<boolean> {
    const link = value.trim()
    if (shareSlug.value || !isLink(link)) return false
    let id: string | undefined
    try {
      id = await linkedCollection(link)
    } catch {
      // Not answered: searched as words, as anything else would be.
      return false
    }
    // Typed over meanwhile: what the box holds now is another search.
    if (!id || text.value.trim() !== link) return false
    await router.push({ name: 'collection', params: { id } })
    return true
  }
  function submit(value: string, search: (value: string) => void) {
    if (shareSlug.value || !isLink(value)) return search(value)
    void open(value).then((opened) => {
      // Not when typed over meanwhile: that is searched in its turn.
      if (!opened && text.value.trim() === value.trim()) search(value)
    })
  }
  function input(event: Event) {
    const field = event.target as HTMLInputElement | null
    if (
      field &&
      (event as InputEvent).inputType === 'insertFromPaste' &&
      isLink(field.value)
    )
      void open(field.value)
  }
  return { submit, input }
}
