const TRAILING_SLASHES = /\/+$/

/**
 * Where the API is, without a trailing slash: `VITE_API_URL` at build time
 * (`https://api.example.com`), or empty for the page's own origin
 * (the dev server's proxy, a server that serves the app itself).
 */
export const API_URL: string = (import.meta.env.VITE_API_URL ?? '').replace(
  TRAILING_SLASHES,
  '',
)
/** Sends the session cookie to the API, which may be on another origin. */
export const API_CREDENTIALS: RequestCredentials = API_URL
  ? 'include'
  : 'same-origin'
