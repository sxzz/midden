// X marks media it no longer serves (deleted by the author, taken down) with
// `ext_media_availability: { status: 'Unavailable', reason }` on the raw
// GraphQL media. Atmosphere lists such media like any other and drops the
// field, as api.fxtwitter.com (the same upstream code) does, so only the
// account path's raw node can tell; this reads it there and marks the
// built post's media, which `normalize` then keeps as unavailable entries.

/** The tweet inside the wrappers a GraphQL result may come in. */
function unwrap(node: any): any {
  let tweet = node
  if (tweet?.__typename === 'TweetWithVisibilityResults') tweet = tweet.tweet
  return tweet?.tweet ?? tweet?.result ?? tweet
}

/**
 * Media ids X marks unavailable in a raw tweet node, with X's reason ('' when
 * it gives none). Covers the reposted and quoted tweets inside it too, whose
 * media a built post lists as its own (a repost) or its quote's.
 */
export function unavailableMedia(raw: any): Map<string, string> {
  const found = new Map<string, string>()
  eachMedia(raw, (media) => {
    const availability = media.ext_media_availability
    if (availability?.status === 'Unavailable')
      found.set(
        media.id_str,
        typeof availability.reason === 'string' ? availability.reason : '',
      )
  })
  return found
}

/**
 * Lets Atmosphere build a post whose unavailable video X lists with no
 * renditions: its `processMedia` reduces the renditions with no initial
 * value and throws on none, taking the whole post with it. Such a video
 * gets one empty rendition (in place, on the node about to be built); it is
 * kept as an unavailable entry, so its address is never used.
 */
export function buildableUnavailable(raw: any): void {
  eachMedia(raw, (media) => {
    if (
      media.ext_media_availability?.status === 'Unavailable' &&
      (media.type === 'video' || media.type === 'animated_gif') &&
      !media.video_info?.variants?.length
    )
      media.video_info = {
        ...media.video_info,
        variants: [{ content_type: 'video/mp4', url: '' }],
      }
  })
}

/** Each raw media of the tweet and of the tweets it reposts or quotes. */
function eachMedia(raw: any, visitMedia: (media: any) => void) {
  const visit = (node: any, depth: number) => {
    const tweet = unwrap(node)
    if (!tweet || typeof tweet !== 'object' || depth > 2) return
    const legacy = tweet.legacy
    for (const media of [
      ...(legacy?.extended_entities?.media ?? []),
      ...(legacy?.entities?.media ?? []),
    ])
      if (typeof media?.id_str === 'string') visitMedia(media)
    visit(legacy?.retweeted_status_result?.result, depth + 1)
    visit(tweet.quoted_status_result?.result, depth + 1)
  }
  visit(raw, 0)
}

/** Marks the built post's media X said is unavailable (`item.unavailable`). */
export function markUnavailable(post: any, found: Map<string, string>): void {
  if (!found.size || !post?.media) return
  for (const item of [
    ...(post.media.all ?? []),
    ...(post.media.photos ?? []),
    ...(post.media.videos ?? []),
  ]) {
    const reason = typeof item?.id === 'string' ? found.get(item.id) : undefined
    if (reason !== undefined) item.unavailable = { reason }
  }
}
