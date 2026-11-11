// Generates resources/icon.png (256x256) without external dependencies.
// Run: node scripts/make-icon.mjs
import fs from 'node:fs'
import zlib from 'node:zlib'

const S = 256
const px = Buffer.alloc(S * S * 4)

const inRoundRect = (x, y, r) => {
  const cx = Math.min(Math.max(x, r), S - 1 - r)
  const cy = Math.min(Math.max(y, r), S - 1 - r)
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
}

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4
    if (!inRoundRect(x, y, 56)) continue
    const t = (x + y) / (2 * S)
    // gradient: indigo -> violet
    let r = Math.round(79 + (139 - 79) * t)
    let g = Math.round(70 + (92 - 70) * t)
    let b = Math.round(229 + (246 - 229) * t)
    // three white dots = three AIs in one hub
    const dots = [
      [84, 128],
      [128, 128],
      [172, 128]
    ]
    for (const [dx, dy] of dots) {
      if ((x - dx) ** 2 + (y - dy) ** 2 <= 18 * 18) r = g = b = 255
    }
    px[i] = r
    px[i + 1] = g
    px[i + 2] = b
    px[i + 3] = 255
  }
}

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

const raw = Buffer.alloc(S * (S * 4 + 1))
for (let y = 0; y < S; y++) px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4)

const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(S, 0)
ihdr.writeUInt32BE(S, 4)
ihdr[8] = 8 // bit depth
ihdr[9] = 6 // RGBA

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw)),
  chunk('IEND', Buffer.alloc(0))
])
fs.mkdirSync('resources', { recursive: true })
fs.writeFileSync('resources/icon.png', png)
console.log('resources/icon.png written')
