import test from 'node:test'
import assert from 'node:assert/strict'
import { WEBP_LOAD_FAIL, WEBP_UNSUPPORTED, createWebpCanvas } from '../../ui/lib/photo/webp-canvas.mjs'
import { THUMB_EDGE, isThumb } from '../../ui/lib/photo/photo.mjs'

const isWebp = b => { const s = Buffer.from(b).toString('latin1', 0, 16); return s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP' }

const pixels = (w, h) => {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) data.set([i % 256, (i * 7) % 256, (i / w) % 256, 255], i * 4)
  return { data, width: w, height: h }
}

const canvas = (w, h, { type = 'image/png', reads = [] } = {}) => ({
  width: w,
  height: h,
  getContext: () => ({ drawImage() {}, getImageData: (x, y, gw, gh) => { reads.push(`${gw}×${gh}`); return pixels(gw, gh) } }),
  toBlob: cb => setTimeout(() => cb(new Blob(['x'.repeat(50)], { type })), 0),
  toDataURL: () => `data:${type};base64,AAAA`,
})

async function withBrowser(opts, run) {
  const g = globalThis
  const saved = { createImageBitmap: g.createImageBitmap, document: g.document, warn: console.warn }
  const reads = []
  g.createImageBitmap = async () => ({ width: opts.w, height: opts.h, close() {} })
  g.document = { createElement: () => canvas(0, 0, { ...opts, reads }) }
  console.warn = () => {}
  try { return { reads, value: await run() } } finally { g.createImageBitmap = saved.createImageBitmap; g.document = saved.document; console.warn = saved.warn }
}

test('#7128 瀏覽器只會給 png（Safari、iPhone）：照片與縮圖仍以真的 webp 送出', async () => {
  const { imageFromBlob } = await import('../../ui/lib/photo/photo-canvas.mjs')
  const { value, reads } = await withBrowser({ w: 640, h: 480 }, () => imageFromBlob(new Blob(['x'], { type: 'image/png' }), 'IMG_1.HEIC.png'))
  assert.ok(isWebp(Buffer.from(value.data, 'base64')), '主圖是 webp')
  assert.deepEqual([value.width, value.height, value.kind], [640, 480, 'image'])
  assert.match(value.name, /\.webp$/)
  assert.ok(isThumb(value.thumb), '縮圖也是 webp，大小在上限內')
  assert.ok(isWebp(Buffer.from(value.thumb.split(',')[1], 'base64')))
  assert.equal(reads[0], '640×480')
  assert.equal(reads[1], `${THUMB_EDGE}×${THUMB_EDGE * 3 / 4}`)
})

test('#7128 瀏覽器自己會編 webp：照舊用它的結果，不下載編碼器', async () => {
  let loads = 0
  const w = createWebpCanvas(async () => { loads++; throw new Error('不該載') })
  const out = await w.blobOf(canvas(8, 8, { type: 'image/webp' }), 0.88)
  assert.equal(out.type, 'image/webp')
  assert.equal(out.size, 50)
  assert.equal(await w.dataUrlOf(canvas(8, 8, { type: 'image/webp' }), 0.7), 'data:image/webp;base64,AAAA')
  assert.equal(loads, 0)
})

test('#7128 編碼器載不下來：講白話、不換尺寸重試；下一次再按會重新載', async () => {
  const tries = []
  const w = createWebpCanvas(async n => { tries.push(n); if (n === 0) throw new TypeError('Importing a module script failed.'); return { openWebpEncoder: async () => () => new Uint8Array([1, 2]) } })
  await assert.rejects(w.blobOf(canvas(8, 8), 0.88), e => e.fatal === true && e.message === WEBP_LOAD_FAIL)
  const out = await w.blobOf(canvas(8, 8), 0.88)
  assert.deepEqual([out.type, out.size], ['image/webp', 2])
  await w.blobOf(canvas(8, 8), 0.78)
  assert.deepEqual(tries, [0, 1], '重試要換網址，載成功後不再載')
})

test('#7128 編碼器開不起來（環境不准跑）：說不能轉 webp；一張編不出來只算這一輪失敗', async () => {
  const blocked = createWebpCanvas(async () => ({ openWebpEncoder: async () => { throw new Error('CompileError') } }))
  await assert.rejects(blocked.blobOf(canvas(8, 8), 0.88), e => e.fatal === true && e.message === WEBP_UNSUPPORTED)
  let opened = 0
  const weak = createWebpCanvas(async () => ({ openWebpEncoder: async () => { opened++; return px => (px.width > 100 ? null : new Uint8Array(3)) } }))
  await assert.rejects(weak.blobOf(canvas(200, 200), 0.88), e => e.fatal !== true)
  assert.equal((await weak.blobOf(canvas(50, 50), 0.88)).size, 3)
  assert.equal(opened, 2, '出錯後重開編碼器')
})
