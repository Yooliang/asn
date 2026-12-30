import fs from 'node:fs'
import path from 'node:path'
import { api, cfg, ensureDir, Fail, need, safeText, UUID_RE, writeAtomic } from './lib.mjs'

const EXT = { 'image/webp': '.webp', 'application/pdf': '.pdf', 'text/plain': '.txt', 'text/markdown': '.md', 'application/json': '.json', 'text/csv': '.csv', 'application/zip': '.zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx' }
const textOk = b => {
  const head = b.subarray(0, 8192), bom = head.toString('latin1', 0, 2)
  if (bom !== '\xff\xfe' && bom !== '\xfe\xff') return !head.includes(0)
  return b.length % 2 === 0 && !head.some((v, i) => i % 2 === 0 && v === 0 && head[i + 1] === 0)
}
const magicOk = (mime, b) => mime === 'image/webp' ? b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'
  : mime === 'application/pdf' ? b.toString('latin1', 0, 5) === '%PDF-'
  : mime === 'application/zip' || mime.includes('openxmlformats') ? b[0] === 0x50 && b[1] === 0x4b
  : textOk(b)

async function main(argv) {
  const i = argv.indexOf('--id'), id = i >= 0 ? argv[i + 1] : ''
  const o = argv.indexOf('--out'), out = o >= 0 ? argv[o + 1] : ''
  if (!UUID_RE.test(id ?? '')) throw new Fail(1, '用法：node attach.mjs --id <附件編號> [--out <路徑>]')
  need()
  let info
  try { info = await api('attach_url', { query: `&id=${id}` }) }
  catch (e) { throw new Fail(4, `取不到下載網址：${e.status === 404 ? '找不到，或你沒有權限' : e.status === 410 ? '已過期（超過 30 天，檔案已刪除）' : e.message}`) }
  const u = new URL(info?.url)
  const RELAY_HOST = 'relay.myasn.app', LEGACY_HOST = 'etccgmkrosbzpltudlgt.supabase.co'
  const baseHost = new URL(cfg.baseUrl).host
  const OFFICIAL_HOSTS = baseHost === RELAY_HOST ? [RELAY_HOST] : baseHost === LEGACY_HOST ? [RELAY_HOST, LEGACY_HOST] : [baseHost]
  const hostOk = OFFICIAL_HOSTS.includes(u.host)
  if (!hostOk || u.protocol !== 'https:') throw new Fail(4, '下載網址不在 ASN 的主機上，拒絕下載')
  const mime = String(info.mime ?? '')
  if (!EXT[mime]) throw new Fail(4, '不認得的檔案型別，拒絕存檔')
  ensureDir(cfg.attachDir)
  let base = safeText(info.name, 60).replace(/\s+/g, '_') || 'file'
  if (!base.toLowerCase().endsWith(EXT[mime])) base += EXT[mime]
  const target = out ? path.resolve(out) : path.join(cfg.attachDir, `${id.slice(0, 8)}-${base}`)
  const whole = () => !Number.isInteger(info.bytes) || fs.statSync(target).size === info.bytes
  if (fs.existsSync(target) && (out || whole())) { if (out) throw new Fail(1, `目的地已有檔案，不覆蓋：${target}`); console.log(`saved ${target}`); return }
  const res = await fetch(u, { signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Fail(4, `下載失敗：HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const limit = (mime === 'image/webp' ? 5 : 25) * 1024 * 1024
  if (buf.length > limit) throw new Fail(4, '檔案超過上限，拒絕存檔')
  if (Number.isInteger(info.bytes) && buf.length !== info.bytes) throw new Fail(4, `檔案大小不符（應為 ${info.bytes}，收到 ${buf.length}）`)
  if (!magicOk(mime, buf)) throw new Fail(4, '檔案內容跟型別對不上，拒絕存檔')
  writeAtomic(target, buf)
  console.log(`saved ${target}`)
}
main(process.argv.slice(2)).then(() => {}, e => { console.error(e instanceof Fail ? e.message : `錯誤：${e.message}`); process.exitCode = e instanceof Fail ? e.code : 4 })
