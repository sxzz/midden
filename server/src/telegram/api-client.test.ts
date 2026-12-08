import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { Api } from 'grammy'
import { pino } from 'pino'
import { afterEach, describe, expect, test } from 'vitest'
import { testContext } from '#testing/context.ts'
import { addUser } from '#testing/users.ts'
import { bindAccount } from '#users/telegram.ts'
import { telegramClient } from './api-client.ts'
import { launchBot, type BotHandle } from './launch.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { AddressInfo, Socket } from 'node:net'

let server: Server | undefined
let bot: BotHandle | undefined
let ctx: AccountsContext | undefined
afterEach(async () => {
  await bot?.stop()
  bot = undefined
  await ctx?.queue.stop()
  ctx = undefined
  server?.closeAllConnections()
  server?.close()
  server = undefined
})

/**
 * A Bot API whose connections go silent once they have answered and sat
 * idle: what a connection dropped on the way (a NAT, a proxy) looks like
 * from here, the request written and never answered. Answers after
 * `delayMs`.
 */
async function silentAfterIdle(delayMs = 0) {
  const answered = new WeakSet<Socket>()
  const sockets: Socket[] = []
  server = createServer((req, res) => {
    if (answered.has(req.socket)) return
    if (!sockets.includes(req.socket)) sockets.push(req.socket)
    req.resume()
    setTimeout(() => {
      answered.add(req.socket)
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          ok: true,
          result: { id: 1, is_bot: true, first_name: 'B', username: 'B' },
        }),
      )
    }, delayMs)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  return { apiRoot: `http://127.0.0.1:${port}`, sockets }
}

const within = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([
    promise,
    sleep(ms).then(() => {
      throw new Error(`no answer in ${ms} ms`)
    }),
  ])

describe('the bot’s connections to Telegram', () => {
  test('one idle past the limit is not reused: a connection gone silent meanwhile holds no call', async () => {
    const { apiRoot, sockets } = await silentAfterIdle()
    const api = new Api('1:t', telegramClient({ apiRoot }, 100))
    await api.getMe()
    await sleep(300)
    await within(api.getMe(), 2000)
    expect(sockets).toHaveLength(2)
  })

  test('a call slower than the limit, a long poll, is still answered', async () => {
    const { apiRoot } = await silentAfterIdle(300)
    const api = new Api('1:t', telegramClient({ apiRoot }, 100))
    await within(api.getMe(), 2000)
  })
})

/**
 * A Bot API whose connections are dropped on the way once they sit idle
 * past `idleMs`: a request on one is never answered. The long poll keeps
 * its own busy, as Telegram's does.
 */
async function droppedWhenIdle(idleMs: number) {
  const answeredAt = new WeakMap<Socket, number>()
  const updates: unknown[] = []
  const calls: string[] = []
  server = createServer(async (req, res) => {
    const at = answeredAt.get(req.socket)
    if (at !== undefined && Date.now() - at > idleMs) return
    await new Promise((resolve) => req.resume().on('end', resolve))
    const method = req.url!.split('/').at(-1)!
    calls.push(method)
    let result: unknown = true
    if (method === 'getMe')
      result = { id: 42, is_bot: true, first_name: 'M', username: 'MiddenBot' }
    else if (method === 'getUpdates') {
      if (!updates.length) await sleep(50)
      result = updates.splice(0)
    } else if (method.startsWith('send'))
      result = { message_id: 1, date: 0, chat: { id: 7, type: 'private' } }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ ok: true, result }))
    answeredAt.set(req.socket, Date.now())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  return { apiRoot: `http://127.0.0.1:${port}`, updates, calls }
}

describe('the bot after its connections sat idle', () => {
  test(
    'sends at once beside the long poll, and stops at once',
    { timeout: 10_000 },
    async () => {
      const { apiRoot, calls } = await droppedWhenIdle(200)
      const logs: string[] = []
      ctx = testContext({
        logger: pino({ level: 'warn' }, { write: (line) => logs.push(line) }),
      })
      // A bound user's commands are set as polling starts: a connection
      // beside the long poll's, idle from then on.
      bindAccount(ctx.db, addUser(ctx.db), { id: '8', name: 'V' }, '7')
      bot = launchBot({
        ctx,
        token: '1:t',
        owner: '7',
        version: 'test',
        client: { apiRoot },
        // Shorter than the way's own idle limit, as IDLE_SOCKET is.
        idleSocketMs: 100,
        requestTimeoutMs: 1000,
        stopTimeoutMs: 1000,
      })
      await bot.settled
      expect(bot.state()).toBe('running')
      await expect
        .poll(() => calls.filter((m) => m === 'setMyCommands').length)
        .toBe(2)
      await sleep(400)
      // What a delivery sends, while the long poll waits: not on the
      // connection dropped meanwhile.
      bot.notify('hello')
      await expect
        .poll(() => calls.includes('sendMessage'), { timeout: 2000 })
        .toBe(true)
      await sleep(400)
      const started = Date.now()
      await bot.stop()
      bot = undefined
      expect(Date.now() - started).toBeLessThan(1000)
      expect(logs.join('')).not.toContain('stop timed out')
    },
  )
})
