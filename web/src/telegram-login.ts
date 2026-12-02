// The login page's link to the bot names the page's own origin, so the
// bot answers with the /login link for this domain and nobody picks one:
// `/start login_<id>`, the id being the origin's SHA-256 cut to 16
// base64url characters. Telegram takes 1-64 of `A-Za-z0-9_-` as /start's
// parameter, which a long host would not fit; the bot hashes the
// configured origins the same way to find this one
// (server/src/telegram/login-start.ts, which tests the same example).

/** The /start parameter that asks the bot for a login link on `origin`. */
export async function loginStartParam(origin: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(origin)),
  )
  const base64url = btoa(String.fromCodePoint(...digest))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
  return `login_${base64url.slice(0, 16)}`
}

/** The link that opens the bot with Start asking for that login link. */
export async function telegramLoginLink(
  bot: string,
  origin = location.origin,
): Promise<string> {
  return `https://t.me/${encodeURIComponent(bot)}?start=${await loginStartParam(origin)}`
}
