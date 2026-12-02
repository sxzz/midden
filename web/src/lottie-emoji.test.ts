import { expect, it } from 'vitest'
import { readAnimation } from './lottie-emoji'

it('reads a .tgs file: gzipped JSON, unpacked', async () => {
  const data = { v: '5.5.2', fr: 60, layers: [] }
  const gzipped = new Response(
    Response.json(data).body!.pipeThrough(new CompressionStream('gzip')),
  )
  expect(
    await readAnimation(new Response(await gzipped.arrayBuffer())),
  ).toEqual(data)
  await expect(
    readAnimation(new Response('', { status: 404 })),
  ).rejects.toThrow('animation: 404')
})
