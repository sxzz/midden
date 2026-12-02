// Playing an animated (Lottie) custom emoji. The player is loaded the first
// time one is on screen, and not at all otherwise: the light build
// (SVG only, no expressions) is all a Telegram emoji needs. An animation
// is a `.tgs` file, its JSON gzipped, read once however many times the
// emoji shows.

type Player = typeof import('lottie-web/build/player/lottie_light').default
export type Animation = ReturnType<Player['loadAnimation']>

let player: Promise<Player> | undefined
const animations = new Map<string, Promise<unknown>>()

const loadPlayer = () =>
  (player ??= import('lottie-web/build/player/lottie_light').then(
    (module) => module.default,
  ))

/** A `.tgs` file's animation: its gzipped JSON, unpacked. */
export function readAnimation(response: Response): Promise<unknown> {
  if (!response.ok || !response.body)
    return Promise.reject(new Error(`animation: ${response.status}`))
  const unpacked = response.body.pipeThrough(new DecompressionStream('gzip'))
  return new Response(unpacked).json()
}

function animation(url: string): Promise<unknown> {
  let found = animations.get(url)
  if (!found) {
    found = fetch(url, { referrerPolicy: 'no-referrer' }).then(readAnimation)
    // A failure may pass: the next showing tries again.
    found.catch(() => animations.delete(url))
    animations.set(url, found)
  }
  return found
}

/** Play the animation at `url` in `container`, looping. */
export async function playLottie(
  container: Element,
  url: string,
): Promise<Animation> {
  const [lottie, data] = await Promise.all([loadPlayer(), animation(url)])
  return lottie.loadAnimation({
    container,
    renderer: 'svg',
    loop: true,
    autoplay: true,
    // Each showing has its own copy: the player changes what it is given.
    animationData: structuredClone(data),
    rendererSettings: { preserveAspectRatio: 'xMidYMid meet' },
  })
}
