import { gpsExif, webpWithExif } from './photo-location.mjs'
import { isHeicBytes } from './heif-exif.mjs'
import { t } from '../i18n/t.mjs'
import { photoLocationWanted } from '../settings/account-security.mjs'
import { phonePhotoLocation } from './phone-photo-location.mjs'
import { FILE_EXT_TEXT, FILE_MAX_BYTES, PHOTO_MAX_BYTES, PHOTO_PICK_MAX, THUMB_EDGE, cleanPhotoName, fileMimeOf, fitSize, isThumb, photoPlan, webpName } from './photo.mjs'
import { createWebpCanvas, blobBase64 } from './webp-canvas.mjs'
import { toBase64 } from '../voice/wav.mjs'

const { blobOf, dataUrlOf } = createWebpCanvas()

function drawTo(bmp, w, h) {
  const cv = document.createElement('canvas')
  cv.width = w; cv.height = h
  const g = cv.getContext('2d')
  g.imageSmoothingQuality = 'high'
  g.drawImage(bmp, 0, 0, w, h)
  return cv
}

async function locationOf(blob, wanted, always) {
  try {
    const exif = gpsExif(new Uint8Array(await blob.arrayBuffer()))
    if (!exif && !always) return null
    return (await wanted()) && exif ? exif : null
  } catch (e) {
    console.warn('[photo] location unreadable, sending without it', e)
    return null
  }
}

function withLocation(buf, exif, w, h) {
  if (!exif) return buf
  const out = webpWithExif(buf, exif, w, h)
  if (!out) console.warn('[photo] location could not be put back, sending without it')
  return out ?? buf
}

const bytesOf = async blob => new Uint8Array(await blob.arrayBuffer())

const heicFile = (blob, fileName) => /\.(?:heic|heif)$/i.test(String(fileName ?? '')) || /^image\/hei[cf](?:-sequence)?$/i.test(blob?.type ?? '')

async function unreadableText(blob, name) {
  if (heicFile(blob, name)) return t('photo.heic_unreadable')
  try {
    if (isHeicBytes(new Uint8Array(await blob.slice(0, 1024).arrayBuffer()))) return t('photo.heic_unreadable')
  } catch (e) { console.warn('[photo] format check unreadable, using the general message', e) }
  return '讀不了這個圖片檔，請換一張。'
}

export async function imageFromBlob(blob, name = 'photo', { keepLocation = photoLocationWanted, askEvenWithout = phonePhotoLocation() !== null } = {}) {
  if (!blob || (!/^image\//.test(blob.type) && !heicFile(blob, name))) throw new Error('請選一個圖片檔。')
  if (blob.size > PHOTO_PICK_MAX) throw new Error('圖片檔太大了（上限 30 MB），請換一張。')
  const exif = await locationOf(blob, keepLocation, askEvenWithout)
  let bmp
  try { bmp = await createImageBitmap(blob) } catch (e) {
    console.warn('[photo] image decode failed', e)
    throw new Error(await unreadableText(blob, name))
  }
  try {
    let allocFailed = false
    for (const { w, h } of photoPlan(bmp.width, bmp.height)) {
      try {
        const cv = drawTo(bmp, w, h)
        for (const q of [0.88, 0.78, 0.68, 0.55, 0.42]) {
          const out = await blobOf(cv, q)
          const buf = withLocation(await bytesOf(out), exif, w, h)
          if (buf.length <= PHOTO_MAX_BYTES) {
            return { kind: 'image', name: webpName(name), data: toBase64(buf), width: w, height: h, thumb: await makeThumb(bmp) }
          }
        }
      } catch (e) {
        if (e && e.fatal) throw e
        allocFailed = true
        console.warn('[photo] 這一輪畫布配不出來，改試下一輪較小的尺寸', w, h, e)
      }
    }
    if (allocFailed) throw new Error('這台裝置處理不了這麼大的圖，請換一張或先縮小。')
    throw new Error('照片壓縮後還是超過 5 MB，請換一張或先縮小。')
  } finally { bmp.close?.() }
}

export async function fileFromBlob(blob, name = 'file') {
  const clean = cleanPhotoName(name, 'file')
  if (!blob || !blob.size) throw new Error('這個檔案是空的。')
  if (!fileMimeOf(clean)) throw new Error(`這種檔案不能傳（可傳：${FILE_EXT_TEXT}；圖片請用「傳照片」）。`)
  if (blob.size > FILE_MAX_BYTES) throw new Error('檔案太大了（上限 25 MB）。')
  return { kind: 'file', name: clean, data: await blobBase64(blob) }
}

export const attachmentFromFile = file => (file && (/^image\//.test(file.type) || heicFile(file, file.name)) ? imageFromBlob(file, file.name) : fileFromBlob(file, file?.name))

export const photoFromFile = file => imageFromBlob(file, file?.name)

async function makeThumb(bmp) {
  for (const edge of [THUMB_EDGE, 192, 128]) {
    try {
      const { w, h } = fitSize(bmp.width, bmp.height, edge)
      const cv = drawTo(bmp, w, h)
      for (const q of [0.7, 0.5, 0.35]) {
        const u = await dataUrlOf(cv, q)
        if (isThumb(u)) return u
      }
    } catch (e) { console.warn('[photo] 縮圖畫布失敗，改試更小的', edge, e) }
  }
  return null
}
