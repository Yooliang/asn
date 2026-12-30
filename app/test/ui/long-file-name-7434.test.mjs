import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanPhotoName, webpName } from '../../ui/lib/photo/photo.mjs'
import { fileFromBlob } from '../../ui/lib/photo/photo-canvas.mjs'
import { parsePhoto } from '../../ui/lib/web/web-attach.mjs'

const PAPER = 'Smith and Chen - 2023 - A long title about biogas engines and how they run in cold weather, part 2.pdf'
const pdf = new Blob(['%PDF-1.7\n'], { type: 'application/pdf' })

test('#7434 檔名超過 80 個字的 PDF 傳得出去：縮短檔名、留著副檔名', async () => {
  assert.ok(PAPER.length > 80)
  const item = await fileFromBlob(pdf, PAPER)
  assert.match(item.name, /^Smith and Chen - 2023 .*\.pdf$/)
  assert.ok(item.name.length <= 80)
  assert.equal(parsePhoto({ ...item, kind: 'file' }).mime, 'application/pdf')
})

test('#7434 照片的長檔名也留著 .webp', () => {
  const name = webpName(`${'很長的照片名字'.repeat(20)}.jpg`)
  assert.ok(name.length <= 80 && name.length > 70)
  assert.ok(name.endsWith('.webp'))
})

test('#7434 縮短時不把表情符號切成半個；沒有副檔名的照舊留前 80 個字', () => {
  const name = cleanPhotoName(`${'a'.repeat(75)}😀😀😀.pdf`)
  assert.equal(name, `${'a'.repeat(75)}.pdf`)
  assert.equal(cleanPhotoName('字'.repeat(200)).length, 80)
  assert.equal(cleanPhotoName(`${'字'.repeat(76)}.pdf`), `${'字'.repeat(76)}.pdf`)
})
