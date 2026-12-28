// Draws the app icon from scripts/icon/*.svg: small.svg for 16-48 px (bold shapes), large.svg from 64 px up.
//   resources/icon.ico (window, taskbar, tray, installer) and resources/icon.png (256 px, Windows notifications)
// Run: node_modules\.bin\electron.cmd scripts/make-icon.cjs
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const SMALL = [16, 20, 24, 28, 32, 40, 48]
const LARGE = [64, 128, 256]
const res = join(__dirname, '..', 'resources')
const svg = (name) => 'data:image/svg+xml;base64,' + readFileSync(join(__dirname, 'icon', name)).toString('base64')

/** 32-bit BMP entry of an .ico (every Windows tool reads it): bottom-up BGRA + a 1-bit mask (1 = clear,
 *  for old drawing code that ignores alpha) */
function bmp(rgba, n) {
  const head = Buffer.alloc(40)
  head.writeUInt32LE(40, 0)
  head.writeInt32LE(n, 4)
  head.writeInt32LE(n * 2, 8)
  head.writeUInt16LE(1, 12)
  head.writeUInt16LE(32, 14)
  const px = Buffer.alloc(n * n * 4)
  const row = Math.ceil(n / 32) * 4
  const mask = Buffer.alloc(row * n)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const s = (y * n + x) * 4
      const d = ((n - 1 - y) * n + x) * 4
      px[d] = rgba[s + 2]
      px[d + 1] = rgba[s + 1]
      px[d + 2] = rgba[s]
      px[d + 3] = rgba[s + 3]
      if (rgba[s + 3] < 128) mask[(n - 1 - y) * row + (x >> 3)] |= 0x80 >> (x & 7)
    }
  return Buffer.concat([head, px, mask])
}

function ico(entries) {
  const head = Buffer.alloc(6 + entries.length * 16)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(entries.length, 4)
  let at = head.length
  entries.forEach(({ n, data }, i) => {
    const o = 6 + i * 16
    head[o] = head[o + 1] = n === 256 ? 0 : n
    head.writeUInt16LE(1, o + 4)
    head.writeUInt16LE(32, o + 6)
    head.writeUInt32LE(data.length, o + 8)
    head.writeUInt32LE(at, o + 12)
    at += data.length
  })
  return Buffer.concat([head, ...entries.map((e) => e.data)])
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false })
  await win.loadURL('about:blank')
  const draw = (src, n) =>
    win.webContents.executeJavaScript(`(async () => {
      const i = new Image(); i.src = ${JSON.stringify(src)}; await i.decode()
      const c = document.createElement('canvas'); c.width = c.height = ${n}
      const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(i, 0, 0, ${n}, ${n})
      return { rgba: [...x.getImageData(0, 0, ${n}, ${n}).data], png: c.toDataURL('image/png').split(',')[1] }
    })()`)
  const entries = []
  for (const n of [...SMALL, ...LARGE]) {
    const { rgba, png } = await draw(svg(SMALL.includes(n) ? 'small.svg' : 'large.svg'), n)
    const file = Buffer.from(png, 'base64')
    entries.push({ n, data: n === 256 ? file : bmp(rgba, n) })
    if (n === 256) writeFileSync(join(res, 'icon.png'), file)
  }
  writeFileSync(join(res, 'icon.ico'), ico(entries))
  console.log('resources/icon.ico, icon.png written:', entries.map((e) => e.n).join(' '))
  app.quit()
}).catch((e) => {
  console.error(e)
  app.exit(1)
})
