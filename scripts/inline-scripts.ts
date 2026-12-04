import { createHash } from 'node:crypto'

const INLINE = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g

/**
 * A CSP source for each inline script of a page, by its hash: `script-src
 * 'self'` alone refuses them. The web app's index.html needs its own to run,
 * to set the theme and the text size before the first style is computed.
 */
export const inlineScriptSources = (html: string) =>
  [...html.matchAll(INLINE)].map(
    ([, code]) =>
      `'sha256-${createHash('sha256').update(code!).digest('base64')}'`,
  )
