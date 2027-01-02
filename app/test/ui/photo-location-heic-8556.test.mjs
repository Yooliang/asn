import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { gpsExif, GPS_IFD_TAG } from '../../ui/lib/photo/photo-location.mjs'
import { heifTiff } from '../../ui/lib/photo/heif-exif.mjs'

const fixture = name => new Uint8Array(fs.readFileSync(new URL(`../fixtures/photo-gps/${name}`, import.meta.url)))
const text = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n))

function place(tiff) {
  const le = tiff[0] === 0x49
  const dv = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
  const ifd0 = dv.getUint32(4, le)
  assert.equal(dv.getUint16(ifd0 + 2, le), GPS_IFD_TAG)
  const gps = dv.getUint32(ifd0 + 10, le)
  const out = {}
  for (let k = 0; k < dv.getUint16(gps, le); k++) {
    const e = gps + 2 + k * 12
    const tag = dv.getUint16(e, le), type = dv.getUint16(e + 2, le), count = dv.getUint32(e + 4, le)
    if (type === 5) {
      const at = dv.getUint32(e + 8, le)
      out[tag] = Array.from({ length: count }, (_, n) => Math.round((dv.getUint32(at + n * 8, le) / dv.getUint32(at + n * 8 + 4, le)) * 1e4) / 1e4)
    } else if (type === 2) out[tag] = text(tiff, e + 8, Math.min(count, 4)).replace(/\0+$/, '')
  }
  return [out[1], out[2], out[3], out[4]]
}

test('#8556 HEIC（Pillow 加 pillow-heif 寫的真檔）：取得出拍攝地點，只留地點、相機型號不跟過去', () => {
  const exif = gpsExif(fixture('gps.heic'))
  assert.ok(exif)
  assert.deepEqual(place(exif), ['N', [25, 2, 34.56], 'E', [121, 33, 12.34]])
  assert.ok(!text(exif, 0, exif.length).includes('TestCam'))
})

test('#8556 沒有拍攝地點的 HEIC、不是 HEIC 的檔：拿不到位置，也不丟錯', () => {
  assert.equal(gpsExif(fixture('plain.heic')), null)
  assert.equal(heifTiff(fixture('gps-mm.jpg')), null)
  assert.equal(heifTiff(fixture('gps.webp')), null)
  assert.equal(heifTiff(null), null)
})

test('#8556 截斷或亂改的 HEIC：每個長度都不丟錯，讀到的位置不超出檔案', () => {
  const whole = fixture('gps.heic')
  for (let n = 0; n < whole.length; n++) {
    const part = whole.slice(0, n)
    const t = heifTiff(part)
    if (t) assert.ok(t.byteOffset + t.length <= part.length)
    assert.doesNotThrow(() => gpsExif(part))
  }
  for (let at = 0; at < whole.length; at += 3) {
    const bad = whole.slice()
    bad[at] ^= 0xff
    assert.doesNotThrow(() => gpsExif(bad), String(at))
  }
})
