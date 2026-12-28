import fs from 'node:fs'
import path from 'node:path'
import { api, ATTACH_TYPES, attachContentOk, attachLimit, cfg, ensureDir, Fail, need, onRelayHost, safeText, UUID_RE, writeAtomic } from './lib.mjs'

const EXT = Object.fromEntries(Object.entries(ATTACH_TYPES).map(([ext, mime]) => [mime, `.${ext}`]))

async function main(argv) {
  const i = argv.indexOf('--id'), id = i >= 0 ? argv[i + 1] : ''
  const o = argv.indexOf('--out'), out = o >= 0 ? argv[o + 1] : ''
  if (!UUID_RE.test(id ?? '')) throw new Fail(1, '用法：node attach.mjs --id <附件編號> [--out <路徑>]')
  need()
  let info
  try { info = await api('attach_url', { query: `&id=${id}` }) }
  catch (e) { throw new Fail(4, `取不到下載網址：${e.status === 404 ? '找不到，或你沒有權限' : e.status === 410 ? '已過期（超過 30 天，檔案已刪除）' : e.message}`) }
  if (![cfg.baseUrl, cfg.baseUrl.replace(/^http:/, 'https:')].some(base => onRelayHost(info?.url, base))) throw new Fail(4, '下載網址不在 ASN 的主機上，拒絕下載')
  const mime = String(info.mime ?? '')
  if (!EXT[mime]) throw new Fail(4, '不認得的檔案型別，拒絕存檔')
  ensureDir(cfg.attachDir)
  let base = safeText(info.name, 60).replace(/\s+/g, '_') || 'file'
  if (!base.toLowerCase().endsWith(EXT[mime])) base += EXT[mime]
  const target = out ? path.resolve(out) : path.join(cfg.attachDir, `${id.slice(0, 8)}-${base}`)
  const whole = () => !Number.isInteger(info.bytes) || fs.statSync(target).size === info.bytes
  if (fs.existsSync(target) && (out || whole())) { if (out) throw new Fail(1, `目的地已有檔案，不覆蓋：${target}`); console.log(`saved ${target}`); return }
  const res = await fetch(info.url, { signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Fail(4, `下載失敗：HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > attachLimit(mime)) throw new Fail(4, '檔案超過上限，拒絕存檔')
  if (Number.isInteger(info.bytes) && buf.length !== info.bytes) throw new Fail(4, `檔案大小不符（應為 ${info.bytes}，收到 ${buf.length}）`)
  if (!attachContentOk(mime, buf)) throw new Fail(4, '檔案內容跟型別對不上，拒絕存檔')
  writeAtomic(target, buf)
  console.log(`saved ${target}`)
}
main(process.argv.slice(2)).then(() => {}, e => { console.error(e instanceof Fail ? e.message : `錯誤：${e.message}`); process.exitCode = e instanceof Fail ? e.code : 4 })
