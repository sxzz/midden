import type { Host } from '../host'

const noop = () => {}
const ZERO = { top: 0, right: 0, bottom: 0, left: 0 }

/**
 * The Mini App, signed in, as `host()` gives it: each part does nothing
 * unless given. A test puts it behind a mocked `host`:
 *
 *     const telegram = vi.hoisted(() => ({ host: undefined as Host | undefined }))
 *     vi.mock('./host', async (original) => ({
 *       ...(await original<typeof import('./host')>()),
 *       host: () => telegram.host,
 *     }))
 */
export function fakeHost(parts: Partial<Host> = {}): Host {
  return {
    initData: 'signed',
    platform: 'tdesktop',
    dark: () => false,
    frame: () => ({ fullscreen: false, safe: ZERO, content: ZERO }),
    onTheme: () => noop,
    onFrame: () => noop,
    start: noop,
    paint: noop,
    backButton: { show: noop, hide: noop, onClick: () => noop },
    openLink: noop,
    ...parts,
  }
}
