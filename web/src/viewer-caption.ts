// The caption of a slide in the media viewer: the author and text of the
// post an item belongs to, with the item's own description. Built as plain
// DOM because it lives inside the slide, so it travels with the media when
// the slides move. It is one link to the post.
import { previewURL, type Asset, type Collection } from './api'
import { present } from './presentation'
import { collectionHref } from './share'

/** The caption of `item`, of collection `id` read as `source`; none if empty. */
export function slideCaption(
  item: Asset,
  source: Collection | undefined,
  id: string | undefined,
): HTMLElement | undefined {
  const view = source ? present(source) : undefined
  if (!view && !item.alt_text) return
  const root = document.createElement('div')
  root.className = 'slide-caption'
  if (view) {
    const post = document.createElement(id ? 'a' : 'div')
    post.className = 'post-caption'
    if (post instanceof HTMLAnchorElement && id) post.href = collectionHref(id)
    const avatar = document.createElement('span')
    avatar.className = 'caption-avatar'
    avatar.setAttribute('aria-hidden', 'true')
    if (view.avatar && !view.avatar.sensitive) {
      const image = document.createElement('img')
      image.alt = ''
      image.draggable = false
      image.src = previewURL(view.avatar)
      avatar.append(image)
    } else {
      avatar.textContent = view.name.slice(0, 1)
      if (view.nameLang) avatar.lang = view.nameLang
    }
    const content = document.createElement('span')
    content.className = 'caption-content'
    const author = document.createElement('strong')
    author.className = 'caption-author'
    author.textContent = view.name
    if (view.nameLang) author.lang = view.nameLang
    if (view.handle) {
      const handle = document.createElement('span')
      handle.textContent = ` @${view.handle}`
      author.append(handle)
    }
    content.append(author)
    if (view.body) {
      const body = document.createElement('span')
      body.className = 'caption-body'
      body.textContent = view.body
      if (view.lang) body.lang = view.lang
      content.append(body)
    }
    post.append(avatar, content)
    root.append(post)
  }
  if (item.alt_text) {
    const alt = document.createElement('p')
    alt.className = 'alt'
    alt.textContent = item.alt_text
    root.append(alt)
  }
  return root
}
