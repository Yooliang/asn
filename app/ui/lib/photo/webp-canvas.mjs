import { toBase64 } from '../voice/wav.mjs'

const WEBP = 'image/webp'
export const WEBP_LOAD_FAIL = '轉照片用的工具沒有載下來，請檢查網路後再試一次。'
export const WEBP_UNSUPPORTED = '這個環境不能轉成 webp，無法傳照片。'

const fatal = (text, cause) => Object.assign(new Error(text, { cause }), { fatal: true })
const importEncoder = tries => import(new URL(`../../vendor/webp-encoder.mjs${tries ? `?r=${tries}` : ''}`, import.meta.url).href)

export const blobBase64 = async blob => toBase64(new Uint8Array(await blob.arrayBuffer()))

export function createWebpCanvas(load = importEncoder) {
  let native = true
  let encoder = null
  let tries = 0

  const open = async () => {
    let mod
    try { mod = await load(tries++) } catch (e) { throw fatal(WEBP_LOAD_FAIL, e) }
    try { return await mod.openWebpEncoder() } catch (e) { throw fatal(WEBP_UNSUPPORTED, e) }
  }

  const encode = async (cv, q) => {
    encoder ??= open()
    try {
      const run = await encoder
      const bytes = run(cv.getContext('2d').getImageData(0, 0, cv.width, cv.height), Math.round(q * 100))
      if (!bytes) throw new Error('webp 編碼器沒有給結果')
      return new Blob([bytes], { type: WEBP })
    } catch (e) {
      encoder = null
      throw e
    }
  }

  const blobOf = async (cv, q) => {
    if (native) {
      const out = await new Promise(res => cv.toBlob(b => res(b), WEBP, q))
      if (!out) throw new Error('toBlob 回 null')
      if (out.type === WEBP) return out
      native = false
    }
    return encode(cv, q)
  }

  const dataUrlOf = async (cv, q) => {
    if (native) return cv.toDataURL(WEBP, q)
    return `data:${WEBP};base64,${await blobBase64(await encode(cv, q))}`
  }

  return { blobOf, dataUrlOf }
}
