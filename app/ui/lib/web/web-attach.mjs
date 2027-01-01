import { timeoutSignal } from './timeout-signal.mjs'
import { parseUrl } from '../core/parse-url.mjs'
import { FILE_MAX_BYTES, FILE_TYPES, PHOTO_MAX_BYTES, cleanPhotoName, fileMimeOf, photoText } from '../photo/photo.mjs'
import { transferMs } from '../photo/attach-time.mjs'
import { UUID, NODE_ID, WEB_BODY_MAX, bodyTooLong, clientIdOf } from './web-requests.mjs'
import { PAIR_ROOM_RE } from '../chat/pair-transport.mjs'

export const VIEWABLE_TYPES = Object.freeze(['image/webp', 'text/markdown'])
const TEXT_TYPES = ['text/plain', 'text/markdown', 'application/json', 'text/csv']
const startsWith = (bytes, ...codes) => codes.every((c, i) => bytes[i] === c)
export const isWebp = b => b.length >= 12 && startsWith(b, 0x52, 0x49, 0x46, 0x46) && startsWith(b.subarray(8), 0x57, 0x45, 0x42, 0x50)
const isUtf16 = b => startsWith(b, 0xff, 0xfe) || startsWith(b, 0xfe, 0xff)
const textOk = b => {
  const head = b.subarray(0, 8192)
  if (!isUtf16(b)) return !head.includes(0)
  return b.length % 2 === 0 && !head.some((v, i) => i % 2 === 0 && v === 0 && head[i + 1] === 0)
}
export const contentOk = (mime, b) => {
  if (mime === 'image/webp') return isWebp(b)
  if (mime === 'application/pdf') return startsWith(b, 0x25, 0x50, 0x44, 0x46, 0x2d)
  if (TEXT_TYPES.includes(mime)) return textOk(b)
  return b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5)
}
export const mismatchText = (mime, b) => {
  if (startsWith(b, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1) && mime.includes('.openxmlformats-')) return '這個檔案有加密碼，或其實是舊版的 Word、Excel，傳不了。請拿掉密碼另存一份，或先壓縮成 zip 再傳'
  if ((startsWith(b, 0xff, 0xfe) || startsWith(b, 0xfe, 0xff)) && TEXT_TYPES.includes(mime)) return '這個檔案存成 Unicode（UTF-16），傳不了。請另存成 UTF-8，或先壓縮成 zip 再傳'
  return '檔案內容跟副檔名對不上，已取消'
}
export const limitOf = mime => (mime === 'image/webp' ? PHOTO_MAX_BYTES : FILE_MAX_BYTES)

export const base64Bytes = text => Uint8Array.from(globalThis.atob(text), c => c.charCodeAt(0))
export const bytesBase64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return globalThis.btoa(s) }

const bad = text => Object.assign(new Error(text), { code: 'web:bad_request' })

export function parsePhoto(payload) {
  if (!payload || typeof payload !== 'object') throw bad('內容格式不對')
  const isFile = payload.kind === 'file'
  if (payload.kind !== undefined && payload.kind !== 'image' && payload.kind !== 'file') throw bad('不認得的附件種類')
  const tooBig = isFile ? '檔案太大了（上限 25 MB）' : '照片太大了（壓縮後上限 5 MB）'
  if (typeof payload.data !== 'string') throw bad('沒有資料')
  if (payload.data.length > Math.floor((isFile ? FILE_MAX_BYTES : PHOTO_MAX_BYTES) / 3) * 4 + 8) throw bad(tooBig)
  let bytes
  try { bytes = base64Bytes(payload.data) } catch { throw bad('內容不是有效的資料') }
  if (bytes.length === 0) throw bad('內容是空的')
  if (bytes.length > (isFile ? FILE_MAX_BYTES : PHOTO_MAX_BYTES)) throw bad(tooBig)
  const name = cleanPhotoName(payload.name, isFile ? 'file' : 'photo.webp')
  const mime = isFile ? fileMimeOf(name) : 'image/webp'
  if (!mime) throw bad('這種檔案不能傳（可傳：pdf、txt、md、json、csv、zip、docx、xlsx、pptx）')
  if (!contentOk(mime, bytes)) throw bad(isFile ? mismatchText(mime, bytes) : '照片內容不是 webp，請重新選圖')
  if (isFile && [payload.thumb, payload.width, payload.height].some(v => v !== undefined && v !== null)) throw bad('檔案不帶縮圖與尺寸')
  return { kind: isFile ? 'file' : 'image', mime, name, bytes, width: payload.width, height: payload.height, thumb: payload.thumb }
}

export const sameHost = (url, base) => {
  const [u, b] = [parseUrl(url), parseUrl(base)]
  if (!u || !b) return false
  return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname !== '' && u.username === '' && u.password === '' && u.hostname === b.hostname && u.protocol === b.protocol && u.port === b.port
}

export const ATTACH_TEXT = Object.freeze({
  quota_exceeded_agent: 'AI 視窗傳的附件已經佔滿它的空間（保存 30 天後自動清掉），先等舊的過期或請它少傳一些',
  quota_exceeded: '這台設備的附件空間滿了（保存 30 天後自動清掉），晚點再傳',
  file_too_large: '檔案太大了（照片上限 5 MB、檔案上限 25 MB）',
  unsupported_type: 'ASN 不收這種檔案',
  rate_limited: '傳得太頻繁了，請稍後再試',
  not_uploaded: '照片還沒傳完，請再試一次',
  has_metadata: '這張照片帶著拍攝資訊（可能含拍攝位置），沒有寄出；請換一張照片再傳',
  storage_unavailable: 'ASN 暫時讀不到這個附件，請再試一次',
  missing: '找不到這個附件，或你沒有權限下載',
  expired: '這個附件已超過保存期限，檔案已刪除',
})

export const explain = e => {
  const m = String(e?.message ?? e)
  const hit = ['quota_exceeded:agent', 'quota_exceeded', 'file_too_large', 'unsupported_type', 'rate_limited', 'not_uploaded', 'has_metadata', 'storage_unavailable'].find(c => m.includes(c))
  return hit ? ATTACH_TEXT[hit.replace(':', '_')] : m
}

const lacks = (sent, id) => Array.isArray(sent?.attachments_missing) && sent.attachments_missing.includes(id)

const roomBody = (payload, text, id) => {
  const body = { room: payload.room, body: text, attachment_ids: [id], client_id: clientIdOf(payload.client_id) }
  if (typeof payload.from_agent === 'string' && payload.from_agent) body.from_agent = payload.from_agent
  if (Number.isInteger(payload.reply_to) && payload.reply_to >= 1) body.reply_to = payload.reply_to
  if (PAIR_ROOM_RE.test(payload.room)) body.expects_reply = true
  return body
}

const MISSED_KEYS = ['unmatched', 'over_limit', 'out_of_cards']
const missedOf = sent => Object.fromEntries(MISSED_KEYS.filter(k => sent?.[k] !== undefined).map(k => [k, sent[k]]))

const UPLOADED_MAX = 20
const NOT_YET = new Set([408, 429])
const movesOn = (room, e) => room !== null && PAIR_ROOM_RE.test(room) && (e.status === 403 || e.status === 404 || e.backendCode === 'bad_attachment')
const uploaded = new Map()
const keepUpload = (key, id) => {
  uploaded.set(key, id)
  if (uploaded.size > UPLOADED_MAX) uploaded.delete(uploaded.keys().next().value)
}

async function uploadPhoto({ backend, base, fetchFn, log }, photo) {
  const init = await backend.call('attach_init', { body: { kind: photo.kind, mime: photo.mime, name: photo.name, bytes: photo.bytes.length, ...(photo.width ? { width: photo.width } : {}), ...(photo.height ? { height: photo.height } : {}), ...(photo.thumb ? { thumb: photo.thumb } : {}) } }).catch(e => { throw new Error(explain(e)) })
  if (typeof init?.id !== 'string' || !UUID.test(init.id)) throw new Error('ASN 沒有給附件編號')
  if (typeof init.upload_url !== 'string') throw new Error('ASN 沒有給上傳網址')
  if (!sameHost(init.upload_url, base)) throw new Error('上傳網址不在 ASN 的主機上，已取消')
  let put
  try { put = await fetchFn(init.upload_url, { method: 'PUT', headers: { 'content-type': photo.mime }, body: photo.bytes, signal: timeoutSignal(transferMs(photo.bytes.length)) }) } catch (e) {
    log('[ASN]', `網頁附件上傳失敗：${e?.name ?? 'Error'}`)
    throw new Error('照片上傳失敗，請檢查網路後再試')
  }
  if (!put.ok) { log('[ASN]', `網頁附件上傳回 ${put.status}`); throw new Error(`照片上傳失敗（HTTP ${put.status}）`) }
  await backend.call('attach_commit', { body: { id: init.id } }).catch(e => { throw new Error(explain(e)) })
  return init.id
}

export async function sendAttachment({ backend, base, fetchFn = (...a) => globalThis.fetch(...a), log = console.warn }, payload, { sendBody }) {
  const photo = parsePhoto(payload)
  const text = photoText(photo.name, payload.caption, photo.kind)
  if ([...text].length > WEB_BODY_MAX) throw bad(bodyTooLong())
  const room = typeof payload.room === 'string' && payload.room ? payload.room : null
  if (room !== null && !NODE_ID.test(room)) throw bad('群組代號格式不對')
  const mail = room === null ? sendBody({ payload: { ...payload, body: text, expects_reply: true } }) : null
  const key = UUID.test(payload.client_id ?? '') ? payload.client_id : null
  const id = uploaded.get(key) ?? await uploadPhoto({ backend, base, fetchFn, log }, photo)
  if (key) keepUpload(key, id)
  const deliver = (action, body) => backend.call(action, { body }).then(sent => { uploaded.delete(key); return sent }, e => {
    if (e?.status >= 400 && e.status < 500 && !NOT_YET.has(e.status) && !movesOn(room, e)) uploaded.delete(key)
    throw new Error(explain(e))
  })
  if (room !== null) {
    const sent = await deliver('room_post', roomBody({ ...payload, room }, text, id))
    return { ...(PAIR_ROOM_RE.test(room) ? { id: sent?.id ?? null, duplicate: sent?.duplicate === true } : {}), seq: sent?.seq ?? null, attachment_id: id, name: photo.name, bytes: photo.bytes.length, ...(lacks(sent, id) ? { missing_note: `訊息已送出，但 ${photo.name} 沒附上，請再寄一次這個附件` } : {}), ...missedOf(sent) }
  }
  const sent = await deliver('send', { ...mail, attachment_ids: [id] })
  return { id: sent?.id ?? null, attachment_id: id, name: photo.name, bytes: photo.bytes.length, ...(lacks(sent, id) ? { missing_note: `信已寄出，但 ${photo.name} 沒附上，請再寄一次這個附件` } : {}) }
}

export async function attachmentInfo({ backend, base }, id) {
  if (typeof id !== 'string' || !UUID.test(id)) throw bad('附件編號格式不對')
  const info = await backend.call('attach_url', { query: { id } }).catch(e => {
    if (e?.status === 404) throw new Error(ATTACH_TEXT.missing)
    if (e?.status === 410) throw new Error(ATTACH_TEXT.expired)
    throw new Error(explain(e))
  })
  if (typeof info?.url !== 'string' || !sameHost(info.url, base)) throw new Error('下載網址不在 ASN 的主機上，已取消')
  const mime = String(info.mime ?? '')
  if (!Object.values(FILE_TYPES).includes(mime) && mime !== 'image/webp') throw new Error('不認得的檔案型別，已取消')
  return { ...info, mime }
}

async function loadAttachment({ backend, base, fetchFn = (...a) => globalThis.fetch(...a), log = console.warn }, id) {
  const info = await attachmentInfo({ backend, base }, id)
  const { mime } = info
  let res
  try { res = await fetchFn(info.url, { signal: timeoutSignal(transferMs(info.bytes)) }) } catch (e) {
    log('[ASN]', `網頁附件下載失敗：${e?.name ?? 'Error'}`)
    throw new Error('下載失敗，請檢查網路後再試')
  }
  if (!res.ok) { log('[ASN]', `網頁附件下載回 ${res.status}`); throw new Error(`下載失敗（HTTP ${res.status}）`) }
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.length > limitOf(mime)) throw new Error(`檔案超過 ${limitOf(mime) / 1024 / 1024} MB 上限，已取消`)
  if (Number.isInteger(info.bytes) && info.bytes !== bytes.length) throw new Error('檔案大小不符，已取消')
  if (!contentOk(mime, bytes)) throw new Error('檔案內容跟型別對不上，已取消')
  return { name: cleanPhotoName(info.name, 'file'), mime, bytes }
}

export async function fetchAttachment(deps, id) {
  const { name, mime, bytes } = await loadAttachment(deps, id)
  if (!VIEWABLE_TYPES.includes(mime)) throw new Error('這種檔案不能在這裡看，請另存後開啟')
  return { name, mime, data_url: `data:${mime};base64,${bytesBase64(bytes)}` }
}

export const DOWNLOAD_REVOKE_MS = 60_000

export function triggerDownload({ bytes, mime, name }, { doc = globalThis.document, urls = globalThis.URL, later = (fn, ms) => globalThis.setTimeout(fn, ms) } = {}) {
  if (!doc?.createElement || typeof urls?.createObjectURL !== 'function') throw new Error('這個瀏覽器不能下載檔案')
  const href = urls.createObjectURL(new Blob([bytes], { type: mime }))
  const a = doc.createElement('a')
  a.href = href
  a.download = name
  a.rel = 'noopener'
  a.style.display = 'none'
  try {
    doc.body.append(a)
    a.click()
  } finally { a.remove(); later(() => urls.revokeObjectURL(href), DOWNLOAD_REVOKE_MS) }
}

export async function downloadAttachment(deps, id, { download = triggerDownload } = {}) {
  download(await loadAttachment(deps, id))
  return ''
}
