import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { appendDurable, cfg, ensureDir, idArg, nameOf, ownerOf as owner, readJsonl } from './lib.mjs'
import { mailParts, mailText } from './tips.mjs'

const CLAIM_TTL_MS = 10 * 60 * 1000
const dir = path.join(cfg.home, 'processing')
const argv = process.argv.slice(2)
const mails = readJsonl(cfg.inbox)
const done = new Set(readJsonl(cfg.done).map(d => d?.id))
const pick = want => [...new Set(mails.filter(m => m.id === want || (want.length >= 8 && m.id.startsWith(want))).map(m => m.id))]
const claimFile = id => path.join(dir, /^[^\s/\\]+$/.test(id) && Buffer.byteLength(id) <= 200 ? id : `id-${crypto.createHash('sha256').update(id).digest('hex')}`)
const claimedAge = id => { try { return Date.now() - fs.statSync(claimFile(id)).mtimeMs } catch { return null } }

if (argv[0] === '--claim') {
  ensureDir(cfg.home); ensureDir(dir)
  const ids = pick(argv[1] ?? '')
  if (ids.length !== 1) { console.log(ids.length ? '前綴不唯一' : '找不到這封信'); process.exitCode = 1 }
  else if (done.has(ids[0])) { console.log(`已處理過：${ids[0]}`); process.exitCode = 1 }
  else {
    const f = claimFile(ids[0])
    const tryCreate = () => { fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx', mode: 0o600 }) }
    try { tryCreate(); console.log(`claimed ${ids[0]}`) }
    catch (e) {
      if (e.code === 'EEXIST' && claimedAge(ids[0]) > CLAIM_TTL_MS) {
        try { fs.renameSync(f, `${f}.stale-${process.pid}`); fs.unlinkSync(`${f}.stale-${process.pid}`); tryCreate(); console.log(`claimed ${ids[0]} (接手逾時的認領)`) }
        catch { console.log(`別人正在處理：${ids[0]}`); process.exitCode = 1 }
      } else { console.log(`別人正在處理：${ids[0]}`); process.exitCode = 1 }
    }
  }
} else if (argv[0] === '--done') {
  ensureDir(cfg.home)
  let bad = 0
  for (const want of argv.slice(1)) {
    const ids = pick(want)
    if (ids.length !== 1) { console.log(`${ids.length ? '前綴不唯一' : '找不到這封信'}：${want}`); bad++; continue }
    if (!done.has(ids[0])) appendDurable(cfg.done, JSON.stringify({ id: ids[0], done_at: new Date().toISOString() }))
    try { fs.unlinkSync(claimFile(ids[0])) } catch {}
    console.log(done.has(ids[0]) ? `早就標過了：${ids[0]}` : `done ${ids[0]}`)
  }
  process.exitCode = bad ? 1 : 0
} else {
  const all = argv.includes('--all'), json = argv.includes('--json')
  const ai = argv.indexOf('--agent'), agent = ai >= 0 && argv[ai + 1] ? nameOf(argv[ai + 1]) : null
  const seen = new Set()
  const list = mails.filter(m => m?.id && !seen.has(m.id) && seen.add(m.id)).filter(m => all || !done.has(m.id)).filter(m => !agent || owner(m) === agent)
  const toLine = m => !m.to_agent ? '（未指定）' : cfg.names.includes(m.to_agent) ? m.to_agent : `${owner(m)}（信上寫 ${m.to_agent}）`
  const partsOf = m => { const { sender_line, tips_text } = mailParts(m, { fresh: !done.has(m.id) }); return { sender_line, tips_text } }
  const tag = m => { if (done.has(m.id)) return '[已處理] '; const a = claimedAge(m.id); return a !== null && a <= CLAIM_TTL_MS ? '[處理中] ' : '' }
  if (json) for (const m of list) console.log(JSON.stringify({ ...m, ...partsOf(m), done: done.has(m.id), processing: tag(m) === '[處理中] ' }))
  else if (!list.length) console.log(all ? '（信箱是空的）' : '（沒有未處理的信）')
  else for (const m of list) console.log(`${tag(m)}收件=${toLine(m)} 時間=${m.created_at ?? ''}${m.reply_to ? ` 回覆的信=${m.reply_to}` : ''}${m.room ? ` 編號=${idArg(m.id)}` : ''}\n${mailText(m, { fresh: !done.has(m.id) })}\n`)
}
