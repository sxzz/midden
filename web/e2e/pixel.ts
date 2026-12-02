import { Buffer } from 'node:buffer'
import { inflateSync } from 'node:zlib'
import type { Page } from '@playwright/test'

/**
 * The colour drawn at one point of the page, as `[r, g, b]`: what a reader
 * sees there, whatever element or pseudo-element painted it.
 */
export async function pixel(page: Page, x: number, y: number) {
  const png = await page.screenshot({
    clip: { x: Math.floor(x), y: Math.floor(y), width: 1, height: 1 },
    scale: 'css',
  })
  // A 1×1 PNG: its pixel data, inflated, is a filter byte then RGB(A).
  const chunks: Buffer[] = []
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at)
    if (png.toString('ascii', at + 4, at + 8) === 'IDAT')
      chunks.push(png.subarray(at + 8, at + 8 + length))
    at += length + 12
  }
  const data = inflateSync(Buffer.concat(chunks))
  return [data[1]!, data[2]!, data[3]!] as const
}
