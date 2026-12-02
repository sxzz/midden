import { expect, it } from 'vitest'
import { loginStartParam, telegramLoginLink } from './telegram-login'

it('names the origin as the bot reads it', async () => {
  // The same example as server/src/telegram/login-start.test.ts.
  expect(await loginStartParam('https://web.example.com')).toBe(
    'login_xYJwJKeKaAOZBXig',
  )
})

it('fits what Telegram takes for any host', async () => {
  const long = `https://${'a'.repeat(60)}.${'b'.repeat(60)}.example.com:8443`
  for (const origin of ['https://web.example.com', long]) {
    const param = await loginStartParam(origin)
    expect(param).toMatch(/^[\w-]{1,64}$/)
    expect(param).toMatch(/^login_[\w-]{16}$/)
  }
})

it('links to the bot with the page’s own origin', async () => {
  expect(await telegramLoginLink('MiddenBot', 'https://web.example.com')).toBe(
    'https://t.me/MiddenBot?start=login_xYJwJKeKaAOZBXig',
  )
})
