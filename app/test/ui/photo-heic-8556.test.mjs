import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { attachmentFromFile, imageFromBlob } from '../../ui/lib/photo/photo-canvas.mjs'
import { isHeicBytes } from '../../ui/lib/photo/heif-exif.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'

const fixture = name => fs.readFileSync(new URL(`../fixtures/photo-gps/${name}`, import.meta.url))
const HEIC_TEXT = t('photo.heic_unreadable')

async function withBitmap(bitmap, run) {
  const saved = { createImageBitmap: globalThis.createImageBitmap, document: globalThis.document, warn: console.warn }
  const warns = []
  globalThis.createImageBitmap = bitmap
  console.warn = (...a) => warns.push(a)
  try { return { value: await run(), warns } } finally {
    globalThis.createImageBitmap = saved.createImageBitmap
    globalThis.document = saved.document
    console.warn = saved.warn
  }
}

const undecodable = async () => { throw new Error('The source image could not be decoded.') }

test('#8556 解不開的 HEIC 真檔：講白話要先轉 JPG 或 PNG，不再只說讀不了', async () => {
  const blob = new Blob([fixture('gps.heic')], { type: 'image/heic' })
  const { warns } = await withBitmap(undecodable, async () => {
    await assert.rejects(() => imageFromBlob(blob, 'IMG_0001.HEIC'), e => e.message === HEIC_TEXT)
  })
  assert.match(HEIC_TEXT, /HEIC/)
  assert.match(HEIC_TEXT, /JPG/)
  assert.ok(warns.some(a => a.at(-1) instanceof Error), '解碼原文要進 log')
})

test('#8556 改了副檔名的 HEIC、型別空白的 .heic：照樣認得出來講白話', async () => {
  await withBitmap(undecodable, async () => {
    const renamed = new Blob([fixture('plain.heic')], { type: 'image/jpeg' })
    await assert.rejects(() => imageFromBlob(renamed, 'photo.jpg'), e => e.message === HEIC_TEXT)
    const untyped = new File([fixture('plain.heic')], 'IMG_0002.heic', { type: '' })
    await assert.rejects(() => attachmentFromFile(untyped), e => e.message === HEIC_TEXT)
  })
})

test('#8556 不是 HEIC 的壞圖、AVIF 檔頭：維持原本的一般訊息', async () => {
  await withBitmap(undecodable, async () => {
    await assert.rejects(
      () => imageFromBlob(new Blob(['not a photo'], { type: 'image/png' }), 'a.png'),
      e => e.message === '讀不了這個圖片檔，請換一張。',
    )
    const avif = new Uint8Array(32)
    avif.set([0, 0, 0, 32], 0)
    avif.set([...'ftypavif'].map(c => c.charCodeAt(0)), 4)
    avif.set([...'avifmif1miafMA1B'].map(c => c.charCodeAt(0)), 16)
    assert.equal(isHeicBytes(avif), false)
    await assert.rejects(
      () => imageFromBlob(new Blob([avif], { type: 'image/avif' }), 'a.avif'),
      e => e.message === '讀不了這個圖片檔，請換一張。',
    )
  })
  assert.equal(isHeicBytes(new Uint8Array(fixture('gps.heic'))), true)
  assert.equal(isHeicBytes(new Uint8Array(fixture('gps-mm.jpg'))), false)
  assert.equal(isHeicBytes(null), false)
})

test('#8556 解得開的平台不誤擋：HEIC 試解成功就照常送出', async () => {
  const { value } = await withBitmap(async () => ({ width: 40, height: 30, close() {} }), async () => {
    globalThis.document = {
      createElement: () => {
        const cv = {
          width: 0, height: 0,
          getContext: () => ({ imageSmoothingQuality: '', drawImage() {} }),
          toBlob: cb => setTimeout(() => cb(new Blob(['x'.repeat(100)], { type: 'image/webp' })), 0),
          toDataURL: () => 'data:image/webp;base64,AAAA',
        }
        return cv
      },
    }
    return imageFromBlob(new Blob([fixture('plain.heic')], { type: 'image/heic' }), 'IMG_0003.HEIC', { keepLocation: async () => false, askEvenWithout: false })
  })
  assert.equal(value.kind, 'image')
  assert.equal(value.name, 'IMG_0003.webp')
})
