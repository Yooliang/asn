import { UUID, NODE_ID, MAX_BODY } from './web-requests.mjs'

export const IMAGE_LIMIT = 5 * 1024 * 1024
export const FILE_LIMIT = 25 * 1024 * 1024
export const NAME_MAX = 80
export const PHOTO_LABEL = '〔照片〕'
export const FILE_LABEL = '〔檔案〕'
export const FILE_TYPES = Object.freeze({
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', json: 'application/json', csv: 'text/csv', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
})
export const VIEWABLE_TYPES = Object.freeze(['image/webp', 'text/markdown'])
const TEXT_TYPES = ['text/plain', 'text/markdown', 'application/json', 'text/csv']
const BAD_NAME_CHARS = /[〔〕［］【】「」『』()（）[\]{}<>《》`'"“”‘’\\/|:*?;&$%!#^~=,\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu

export const cleanName = (name, fallback) => {
  const spaced = String(name ?? '').replace(BAD_NAME_CHARS, ' ').split(/\s+/).filter(Boolean).join(' ').replace(/^[.\s]+/, '')
  return [...spaced].slice(0, NAME_MAX).join('').trim() || fallback
}

export const fileMime = name => FILE_TYPES[(name.split('.').pop() ?? '').toLowerCase()] ?? null
const startsWith = (bytes, ...codes) => codes.every((c, i) => bytes[i] === c)
export const isWebp = b => b.length >= 12 && startsWith(b, 0x52, 0x49, 0x46, 0x46) && startsWith(b.subarray(8), 0x57, 0x45, 0x42, 0x50)
export const contentOk = (mime, b) => {
  if (mime === 'image/webp') return isWebp(b)
  if (mime === 'application/pdf') return startsWith(b, 0x25, 0x50, 0x44, 0x46, 0x2d)
  if (TEXT_TYPES.includes(mime)) return !b.subarray(0, 8192).includes(0)
  return b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5)
}
export const limitOf = mime => (mime === 'image/webp' ? IMAGE_LIMIT : FILE_LIMIT)

export const base64Bytes = text => Uint8Array.from(globalThis.atob(text), c => c.charCodeAt(0))
export const bytesBase64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return globalThis.btoa(s) }

const bad = text => Object.assign(new Error(text), { code: 'web:bad_request' })

export function parsePhoto(payload) {
  if (!payload || typeof payload !== 'object') throw bad('內容格式不對')
  const isFile = payload.kind === 'file'
  if (payload.kind !== undefined && payload.kind !== 'image' && payload.kind !== 'file') throw bad('不認得的附件種類')
  const tooBig = isFile ? '檔案太大了（上限 25 MB）' : '照片太大了（壓縮後上限 5 MB）'
  if (typeof payload.data !== 'string') throw bad('沒有資料')
  if (payload.data.length > Math.floor((isFile ? FILE_LIMIT : IMAGE_LIMIT) / 3) * 4 + 8) throw bad(tooBig)
  let bytes
  try { bytes = base64Bytes(payload.data) } catch { throw bad('內容不是有效的資料') }
  if (bytes.length === 0) throw bad('內容是空的')
  if (bytes.length > (isFile ? FILE_LIMIT : IMAGE_LIMIT)) throw bad(tooBig)
  const name = cleanName(payload.name, isFile ? 'file' : 'photo.webp')
  const mime = isFile ? fileMime(name) : 'image/webp'
  if (!mime) throw bad('這種檔案不能傳（可傳：pdf、txt、md、json、csv、zip、docx、xlsx、pptx）')
  if (!contentOk(mime, bytes)) throw bad(isFile ? '檔案內容跟副檔名對不上，已取消' : '照片內容不是 webp，請重新選圖')
  if (isFile && [payload.thumb, payload.width, payload.height].some(v => v !== undefined && v !== null)) throw bad('檔案不帶縮圖與尺寸')
  return { kind: isFile ? 'file' : 'image', mime, name, bytes, width: payload.width, height: payload.height, thumb: payload.thumb }
}

export const photoText = (kind, name, caption) => {
  const label = kind === 'file' ? FILE_LABEL : PHOTO_LABEL
  const cap = String(caption ?? '').trimEnd()
  return cap ? `${label}${name}\n${cap}` : `${label}${name}`
}

export const sameHost = (url, base) => {
  if (!URL.canParse(url) || !URL.canParse(base)) return false
  const [u, b] = [new URL(url), new URL(base)]
  return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname !== '' && u.hostname === b.hostname && u.protocol === b.protocol && u.port === b.port
}

export const ATTACH_TEXT = Object.freeze({
  quota_exceeded_agent: 'AI 視窗傳的附件已經佔滿它的空間（保存 30 天後自動清掉），先等舊的過期或請它少傳一些',
  quota_exceeded: '這台設備的照片空間滿了（保存 30 天後自動清掉），晚點再傳',
  file_too_large: '檔案太大了（照片上限 5 MB、檔案上限 25 MB）',
  unsupported_type: 'ASN 不收這種檔案',
  rate_limited: '傳得太頻繁了，請稍後再試',
  not_uploaded: '照片還沒傳完，請再試一次',
  missing: '找不到這個附件，或你沒有權限下載',
  expired: '這個附件已超過保存期限，檔案已刪除',
})

export const explain = e => {
  const m = String(e?.message ?? e)
  const hit = ['quota_exceeded:agent', 'quota_exceeded', 'file_too_large', 'unsupported_type', 'rate_limited', 'not_uploaded'].find(c => m.includes(c))
  return hit ? ATTACH_TEXT[hit.replace(':', '_')] : m
}

const roomBody = (payload, text, id) => {
  const body = { room: payload.room, body: text, attachment_ids: [id] }
  if (typeof payload.from_agent === 'string' && payload.from_agent) body.from_agent = payload.from_agent
  return body
}

export async function sendAttachment({ backend, base, fetchFn = (...a) => globalThis.fetch(...a), log = console.warn }, payload, { sendBody }) {
  const photo = parsePhoto(payload)
  const text = photoText(photo.kind, photo.name, payload.caption)
  if ([...text].length > MAX_BODY) throw bad(`內文超過 ${MAX_BODY} 字`)
  const room = typeof payload.room === 'string' && payload.room ? payload.room : null
  if (room !== null && !NODE_ID.test(room)) throw bad('群組代號格式不對')
  const mail = room === null ? sendBody({ payload: { ...payload, body: text, expects_reply: true } }) : null
  const init = await backend.call('attach_init', { body: { kind: photo.kind, mime: photo.mime, name: photo.name, bytes: photo.bytes.length, ...(photo.width ? { width: photo.width } : {}), ...(photo.height ? { height: photo.height } : {}), ...(photo.thumb ? { thumb: photo.thumb } : {}) } }).catch(e => { throw new Error(explain(e)) })
  if (typeof init?.id !== 'string' || !UUID.test(init.id)) throw new Error('ASN 沒有給附件編號')
  if (typeof init.upload_url !== 'string') throw new Error('ASN 沒有給上傳網址')
  if (!sameHost(init.upload_url, base)) throw new Error('上傳網址不在 ASN 的主機上，已取消')
  let put
  try { put = await fetchFn(init.upload_url, { method: 'PUT', headers: { 'content-type': photo.mime }, body: photo.bytes, signal: AbortSignal.timeout(120_000) }) } catch (e) {
    log('[ASN]', `網頁附件上傳失敗：${e?.name ?? 'Error'}`)
    throw new Error('照片上傳失敗，請檢查網路後再試')
  }
  if (!put.ok) { log('[ASN]', `網頁附件上傳回 ${put.status}`); throw new Error(`照片上傳失敗（HTTP ${put.status}）`) }
  await backend.call('attach_commit', { body: { id: init.id } }).catch(e => { throw new Error(explain(e)) })
  if (room !== null) {
    const sent = await backend.call('room_post', { body: roomBody({ ...payload, room }, text, init.id) }).catch(e => { throw new Error(explain(e)) })
    return { seq: sent?.seq ?? null, attachment_id: init.id, name: photo.name, bytes: photo.bytes.length }
  }
  const sent = await backend.call('send', { body: { ...mail, attachment_ids: [init.id] } }).catch(e => { throw new Error(explain(e)) })
  const missing = Array.isArray(sent?.attachments_missing) && sent.attachments_missing.includes(init.id)
  return { id: sent?.id ?? null, attachment_id: init.id, name: photo.name, bytes: photo.bytes.length, ...(missing ? { missing_note: `信已寄出，但 ${photo.name} 沒附上，請再寄一次這個附件` } : {}) }
}

export async function fetchAttachment({ backend, base, fetchFn = (...a) => globalThis.fetch(...a), log = console.warn }, id) {
  if (typeof id !== 'string' || !UUID.test(id)) throw bad('附件編號格式不對')
  const info = await backend.call('attach_url', { query: { id } }).catch(e => {
    if (e?.status === 404) throw new Error(ATTACH_TEXT.missing)
    if (e?.status === 410) throw new Error(ATTACH_TEXT.expired)
    throw new Error(explain(e))
  })
  if (typeof info?.url !== 'string' || !sameHost(info.url, base)) throw new Error('下載網址不在 ASN 的主機上，已取消')
  const mime = String(info.mime ?? '')
  if (!Object.values(FILE_TYPES).includes(mime) && mime !== 'image/webp') throw new Error('不認得的檔案型別，已取消')
  let res
  try { res = await fetchFn(info.url, { signal: AbortSignal.timeout(120_000) }) } catch (e) {
    log('[ASN]', `網頁附件下載失敗：${e?.name ?? 'Error'}`)
    throw new Error('下載失敗，請檢查網路後再試')
  }
  if (!res.ok) { log('[ASN]', `網頁附件下載回 ${res.status}`); throw new Error(`下載失敗（HTTP ${res.status}）`) }
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.length > limitOf(mime)) throw new Error(`檔案超過 ${limitOf(mime) / 1024 / 1024} MB 上限，已取消`)
  if (Number.isInteger(info.bytes) && info.bytes !== bytes.length) throw new Error('檔案大小不符，已取消')
  if (!contentOk(mime, bytes)) throw new Error('檔案內容跟型別對不上，已取消')
  if (!VIEWABLE_TYPES.includes(mime)) throw new Error('這種檔案不能在這裡看，請另存後開啟')
  return { name: cleanName(info.name, 'file'), mime, data_url: `data:${mime};base64,${bytesBase64(bytes)}` }
}
