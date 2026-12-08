// 對話裡的文件預覽（#3000）的純邏輯（瀏覽器與 node 測試都能跑）：哪些附件能在 ASN 裡看、大小上限、把下載回來的內容解成字、看不了時說什麼。
// 畫面沿用看大圖那一層（chatpane/pane-photo.mjs 的 openDoc、template.mjs 的 viewer）；md 轉畫面用 chat/markdown.mjs 的 renderDocument，pdf 由 pdf-pages.mjs 畫頁。
// 下載、授權、大小與檔頭檢查都在 Rust（media/attach.rs），跟看大圖同一支指令。

/** 文件預覽的大小上限；超過就不下載，請使用者另存 */
export const DOC_MAX_BYTES = 512 * 1024
/** 超過預覽上限時畫面上那一句 */
export const DOC_TOO_BIG = '這個檔案太大，不能在這裡預覽。請另存後開啟。'
/** 內容解不開（不是 UTF-8、不是預期的格式）時畫面上那一句 */
export const DOC_BROKEN = '這個檔案打不開，可能已損壞。請另存後開啟。'
/** 打開是空檔時畫面上那一句 */
export const DOC_EMPTY = '這個檔案是空的。'

const KINDS = { 'text/markdown': 'md', 'application/pdf': 'pdf' }

/** 這個附件能不能在 ASN 裡看：回種類（'md'、'pdf'），不能看回 null。型別以後台記的 mime 為準 */
export const previewKind = p => (p?.kind === 'file' && Object.hasOwn(KINDS, p.mime) ? KINDS[p.mime] : null)

const DATA_URL = /^data:([^;,]*);base64,/

/** data URL → 位元組。不用 fetch 讀 data URL：頁面的 CSP 不准連 data: */
export function dataUrlBytes(url) {
  const m = DATA_URL.exec(String(url ?? ''))
  if (!m) throw new Error(DOC_BROKEN)
  const bin = atob(url.slice(m[0].length))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** data URL → Blob（型別照 data URL 寫的） */
export const dataUrlBlob = url => new Blob([dataUrlBytes(url)], { type: DATA_URL.exec(String(url))?.[1] ?? '' })

/** 下載回來的文件 → 字。超過上限、不是 UTF-8 都丟白話訊息 */
export function docText(url) {
  const bytes = dataUrlBytes(url)
  if (bytes.length > DOC_MAX_BYTES) throw new Error(DOC_TOO_BIG)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch (cause) {
    console.info('[ASN] [文件預覽] 不是 UTF-8：', String(cause?.message ?? cause))
    throw new Error(DOC_BROKEN)
  }
}
