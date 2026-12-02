import { encode } from 'uqr'

/** A QR code as one SVG path, a module to a unit, with its quiet zone. */
export interface QrPath {
  /** The side of the square view box, in modules. */
  size: number
  /** The dark modules. */
  d: string
}

/** The QR code of `text`. */
export function qrPath(text: string): QrPath {
  const { data, size } = encode(text, { ecc: 'M', border: 2 })
  let d = ''
  for (const [y, row] of data.entries()) {
    // Each run of dark modules in a row is one rectangle.
    let x = 0
    while (x < row.length) {
      if (!row[x]) {
        x++
        continue
      }
      let end = x
      while (row[end]) end++
      d += `M${x} ${y}h${end - x}v1h${x - end}z`
      x = end
    }
  }
  return { size, d }
}
