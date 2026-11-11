// Generates small taskbar badge / thumbnail-toolbar icons (32x32 PNG) without external dependencies.
// Run: node scripts/make-badges.mjs  -> resources/badge-approval.png, badge-done.png, thumb-allow.png, thumb-deny.png
import fs from 'node:fs'
import zlib from 'node:zlib'

const S = 32

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (buf) => {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
function encode(px) {
  const raw = Buffer.alloc(S * (S * 4 + 1))
  for (let y = 0; y < S; y++) px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4)
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(S, 0)
  ihdr.writeUInt32BE(S, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/** Distance from point to segment. */
function segDist(x, y, [ax, ay], [bx, by]) {
  const dx = bx - ax
  const dy = by - ay
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy))
}

/**
 * Draw: optional filled circle background + white (or colored) strokes.
 * Supersampled 4x4 for smooth edges.
 */
function draw({ circle, stroke, strokes, width }) {
  const px = Buffer.alloc(S * S * 4)
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let sy = 0; sy < 4; sy++) {
        for (let sx = 0; sx < 4; sx++) {
          const fx = x + (sx + 0.5) / 4
          const fy = y + (sy + 0.5) / 4
          const onStroke = strokes.some(([p, q]) => segDist(fx, fy, p, q) <= width / 2)
          const inCircle = circle && Math.hypot(fx - S / 2, fy - S / 2) <= S / 2 - 1
          let c = null
          if (onStroke) c = stroke
          else if (inCircle) c = circle
          if (c) {
            r += c[0]
            g += c[1]
            b += c[2]
            a += 255
          }
        }
      }
      const i = (y * S + x) * 4
      const n = a / 255
      px[i] = n ? Math.round(r / n) : 0
      px[i + 1] = n ? Math.round(g / n) : 0
      px[i + 2] = n ? Math.round(b / n) : 0
      px[i + 3] = Math.round(a / 16)
    }
  }
  return encode(px)
}

const WHITE = [255, 255, 255]
const RED = [229, 72, 77]
const GREEN = [34, 170, 94]
const check = [
  [[8, 17], [14, 23]],
  [[14, 23], [24, 10]]
]
const cross = [
  [[9, 9], [23, 23]],
  [[23, 9], [9, 23]]
]
const bang = [
  [[16, 7], [16, 18]],
  [[16, 24], [16, 24.5]]
]

fs.mkdirSync('resources', { recursive: true })
fs.writeFileSync('resources/badge-approval.png', draw({ circle: RED, stroke: WHITE, strokes: bang, width: 4.5 }))
fs.writeFileSync('resources/badge-done.png', draw({ circle: GREEN, stroke: WHITE, strokes: check, width: 4 }))
fs.writeFileSync('resources/thumb-allow.png', draw({ circle: null, stroke: GREEN, strokes: check, width: 4.5 }))
fs.writeFileSync('resources/thumb-deny.png', draw({ circle: null, stroke: RED, strokes: cross, width: 4.5 }))
console.log('resources/badge-*.png, thumb-*.png written')
