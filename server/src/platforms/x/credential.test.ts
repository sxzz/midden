import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'vitest'
import { decodeCredential, prepareCredential } from './credential.ts'
import { resolveTarget } from './resolve.ts'

test('adapter owns cookie normalization and opaque credentials', () => {
  const authToken = 'a'.repeat(40)
  const csrfToken = 'b'.repeat(64)
  const input = Buffer.from(
    `other=ignored; auth_token=${authToken}; ct0=${csrfToken};`,
  ).toString('base64')
  for (const text of [
    input,
    input.replace(/=+$/, ''),
    // As the browser shows it, pasted as is.
    `other=ignored; auth_token=${authToken}; ct0=${csrfToken};`,
    JSON.stringify({ auth_token: authToken, csrf_token: csrfToken }),
  ]) {
    assert.deepEqual(decodeCredential(prepareCredential(Buffer.from(text))), {
      authToken,
      csrfToken,
    })
  }
  for (const cookie of [
    'auth_token=short; ct0=short',
    `auth_token=${authToken};auth_token=${authToken};ct0=${csrfToken}`,
    `auth_token=${authToken};ct0=${csrfToken}\r\n`,
  ]) {
    assert.throws(() =>
      prepareCredential(Buffer.from(Buffer.from(cookie).toString('base64'))),
    )
  }
  for (const input of ['invalid!', '{}', 'eA==='])
    assert.throws(() => prepareCredential(Buffer.from(input)))
})
test('adapter owns X target identity', () => {
  for (const host of [
    'x.com',
    'twitter.com',
    'mobile.twitter.com',
    'www.x.com',
  ]) {
    const r = resolveTarget(`https://${host}/fixture/status/123/photo/2?q=1`)
    assert.deepEqual(r, {
      url: 'https://x.com/fixture/status/123',
      platform: 'x',
      kind: 'post',
      objectScope: '',
      externalId: '123',
      refreshOnSubmit: false,
      collection: false,
    })
  }
  // FxEmbed mirrors name the same post, with an optional view and language.
  for (const input of [
    'https://fxtwitter.com/fixture/status/123',
    'https://fixupx.com/fixture/status/123/en',
    'https://d.fxtwitter.com/fixture/status/123/photo/1',
    'https://g.fixupx.com/fixture/status/123/zh-CN/',
  ])
    assert.equal(resolveTarget(input).url, 'https://x.com/fixture/status/123')
  assert.equal(resolveTarget('https://fxtwitter.com/Fixture').handle, 'Fixture')
  // Links without a name take `x`, as this server links posts.
  for (const input of [
    'https://x.com/i/web/status/123',
    'https://twitter.com/i/status/123/',
    'https://fxtwitter.com/i/web/status/123/photo/1',
  ])
    assert.equal(resolveTarget(input).url, 'https://x.com/x/status/123')
  // X opens a post under any name, so `x` (an account of its own) or any
  // other is part of the link only: never a handle to identify or an author.
  for (const name of ['x', 'X', 'someone_else']) {
    const r = resolveTarget(`https://x.com/${name}/status/123`)
    assert.equal(r.url, `https://x.com/${name}/status/123`)
    assert.equal(r.kind, 'post')
    assert.equal(r.externalId, '123')
    assert.equal(r.handle, undefined)
  }
  assert.equal(resolveTarget('https://x.com/x').handle, 'x')
  for (const input of [
    'https://x.com/fixture/status/123/en',
    'https://api.fxtwitter.com/fixture/status/123',
    'https://fxtwitter.com.evil.test/a/status/123',
    'https://x.com.evil.test/a/status/123',
    'https://user@x.com/a/status/123',
    'file:///a/status/123',
    'https://x.com/a/status/no',
  ])
    assert.throws(() => resolveTarget(input))
})
