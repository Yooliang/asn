import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { appendDurable, cfg, ensureDir, headText, idArg, nameOf, ownerOf as owner, readJsonl, safeText } from './lib.mjs'
import { mailParts, mailText } from './tips.mjs'

const CLAIM_TTL_MS = 10 * 60 * 1000
const dir = path.join(cfg.home, 'processing')
const argv = process.argv.slice(2)
const mails = readJsonl(cfg.inbox)
const done = new Set(readJsonl(cfg.done).map(d => d?.id))
const local = fs.existsSync(path.join(cfg.home, 'ledger', 'rooms')) ? await import('./ledger-local.mjs') : null
const book = local?.localMails({ all: argv.length > 0 }) ?? null
const inBook = new Map(book?.mails.map(m => [m.id, m]))
const stored = new Set(mails.map(m => m?.id))
const bookOnly = id => inBook.has(id) && !stored.has(id)
for (const { at, phase, ...mail } of inBook.values()) {
  if (stored.has(mail.id)) continue
  mails.push(mail)
  if (phase === 'done' || phase === 'failed') done.add(mail.id)
}
if (inBook.size) mails.sort((a, b) => (Date.parse(a?.created_at) || 0) - (Date.parse(b?.created_at) || 0))
for (const [room, why] of Object.entries(book?.broken ?? {})) console.error(`對話 ${room} 的本機帳本讀不到（${why}）`)
const ask = (id, op, more) => local.askWriter(book.ledger, { op, room: inBook.get(id).at.room, member: inBook.get(id).at.member, ...more })
const mark = (id, step, more) => ask(id, 'mark', { mark: { step, seqs: [inBook.get(id).at.seq], ...more } })
const refusal = got => got.error ?? got.refused?.[0]?.[1]
const allIds = [...new Set(mails.map(m => m.id))]
const pick = want => (allIds.includes(want) ? [want] : allIds.filter(id => want.length >= 8 && id?.startsWith(want)))
const claimFile = id => path.join(dir, /^[^\s/\\]+$/.test(id) && Buffer.byteLength(id) <= 200 ? id : `id-${crypto.createHash('sha256').update(id).digest('hex')}`)
const claimedAge = id => { try { return Date.now() - fs.statSync(claimFile(id)).mtimeMs } catch { return null } }

if (argv[0] === '--claim') {
  ensureDir(cfg.home); ensureDir(dir)
  const ids = pick(argv[1] ?? '')
  if (ids.length !== 1) { console.log(ids.length ? '前綴不唯一' : '找不到這封信'); process.exitCode = 1 }
  else if (done.has(ids[0])) { console.log(`已處理過：${ids[0]}`); process.exitCode = 1 }
  else if (bookOnly(ids[0])) {
    const got = await ask(ids[0], 'take', { seq: inBook.get(ids[0]).at.seq, by: crypto.randomUUID() })
    console.log(got.ok ? `claimed ${ids[0]}` : `${local.troubleOf(got.error)}：${ids[0]}`)
    process.exitCode = got.ok ? 0 : 1
  } else {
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
    if (inBook.has(ids[0]) && !(bookOnly(ids[0]) && done.has(ids[0]))) {
      const why = refusal(await mark(ids[0], 'done'))
      if (why && why !== 'settled') { console.log(`${local.troubleOf(why)}：${ids[0]}`); bad++; if (bookOnly(ids[0])) continue }
    }
    if (!done.has(ids[0]) && !bookOnly(ids[0])) appendDurable(cfg.done, JSON.stringify({ id: ids[0], done_at: new Date().toISOString() }))
    try { fs.unlinkSync(claimFile(ids[0])) } catch {}
    console.log(done.has(ids[0]) ? `早就標過了：${ids[0]}` : `done ${ids[0]}`)
  }
  process.exitCode = bad ? 1 : 0
} else if (argv[0] === '--fail') {
  const ids = pick(argv[1] ?? ''), w = argv.indexOf('--why')
  const why = ids.length !== 1 ? (ids.length ? '前綴不唯一' : '找不到這封信') : null
  if (why) { console.log(why); process.exitCode = 1 }
  else if (bookOnly(ids[0])) {
    const { at } = inBook.get(ids[0]), code = refusal(await mark(ids[0], 'failed', { by: at.by, why: w > 0 ? argv[w + 1] : undefined }))
    console.log(code ? `${local.troubleOf(code)}：${ids[0]}` : `failed ${ids[0]}`)
    process.exitCode = code ? 1 : 0
  } else { fs.rmSync(claimFile(ids[0]), { force: true }); console.log(`released ${ids[0]}`) }
} else {
  const all = argv.includes('--all'), json = argv.includes('--json')
  const ai = argv.indexOf('--agent'), agent = ai >= 0 && argv[ai + 1] ? nameOf(argv[ai + 1]) : null
  const at = argv.indexOf('--id'), one = at >= 0 ? pick(argv[at + 1] ?? '') : null
  const seen = new Set()
  const list = mails.filter(m => m?.id && !seen.has(m.id) && seen.add(m.id)).filter(m => all || !done.has(m.id)).filter(m => !agent || owner(m) === agent)
  const toLine = m => !m.to_agent ? '（未指定）' : cfg.names.includes(m.to_agent) ? m.to_agent : `${headText(owner(m))}（信上寫 ${headText(m.to_agent)}）`
  const partsOf = m => { const { sender_line, tips_text } = mailParts(m); return { sender_line, tips_text } }
  if (one) list.splice(0, list.length, ...mails.filter(m => one.length === 1 && m.id === one[0]).slice(0, 1))
  const tag = m => { if (done.has(m.id)) return '[已處理] '; if (bookOnly(m.id)) return inBook.get(m.id).phase === 'held' ? '[處理中] ' : ''; const a = claimedAge(m.id); return a !== null && a <= CLAIM_TTL_MS ? '[處理中] ' : '' }
  const brief = book && !one && list.length > local.FULL_LIST
  const shorten = ({ body, tips, ...m }) => ({ ...m, preview: String(body ?? '').slice(0, 80), body_chars: String(body ?? '').length })
  if (brief && json) for (const m of list) console.log(JSON.stringify({ ...shorten(m), done: done.has(m.id), processing: tag(m) === '[處理中] ' }))
  else if (brief) {
    console.log(`共 ${list.length} 封，一次太多，只列清單；看全文：node inbox.mjs --id <編號>`)
    for (const m of list) console.log(`${tag(m)}編號=${idArg(m.id)} 收件=${safeText(toLine(m))} 時間=${m.created_at ?? ''} 要回信=${m.expects_reply === true ? '是' : m.expects_reply === false ? '否' : '未知'} 開頭=${safeText(m.body, 30)} 來源=${[m.from_node, m.from_agent].filter(Boolean).map(headText).join('/')}`)
  } else if (json) for (const m of list) console.log(JSON.stringify({ ...m, ...partsOf(m), done: done.has(m.id), processing: tag(m) === '[處理中] ' }))
  else if (!list.length) console.log(all ? '（信箱是空的）' : '（沒有未處理的信）')
  else for (const m of list) console.log(`${tag(m)}收件=${toLine(m)} 時間=${m.created_at ?? ''}${m.reply_to ? ` 回覆的信=${m.reply_to}` : ''}${m.room ? ` 編號=${idArg(m.id)}` : ''}\n${mailText(m)}\n`)
}
