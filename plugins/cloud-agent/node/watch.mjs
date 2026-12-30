import fs from 'node:fs'
import path from 'node:path'
import { appendDurable, cfg, ensureDir, env, idArg, lock, makeLog, ownerOf, readJsonl, safeText } from './lib.mjs'
import { reportOf } from './report-data.mjs'

ensureDir(cfg.home)
if (!lock(cfg.watchPid, 'watch.mjs')) { console.error('另一個 watch 正在執行'); process.exit(3) }
process.on('SIGINT', () => process.exit(0)); process.on('SIGTERM', () => process.exit(0))
const log = makeLog(cfg.home + '/watch.log')
const wakeUrl = env('WAKE_URL'), wakeToken = env('WAKE_TOKEN')
log(`watch starting; wake configured: ${wakeUrl ? 'yes' : 'no'}`)

const RISKY = /NAS|伺服器|server|刪除|刪檔|rm\s+-|delete|對外寄|寄信給|發信|email|付款|轉帳/i
const announced = new Map(readJsonl(cfg.announced).map(x => [x?.id, x?.after ?? null]))
function pausedBy(m, to) {
  const { limit, retry } = reportOf(to), got = Date.parse(m.received_at)
  const waits = [limit, retry].filter(Boolean).map(w => ({ from: w.at, end: w.cleared ?? w.until }))
  const mine = waits.filter(w => got >= w.from - 600_000 && got <= w.end).map(w => w.end)
  return { hold: waits.some(w => Date.now() < w.end), after: mine.length ? Math.max(...mine) : null }
}

const ledgerRooms = path.join(cfg.home, 'ledger', 'rooms')
let ledgerWatch = null
async function ledgerMails() {
  if (!fs.existsSync(ledgerRooms)) return []
  if (!ledgerWatch) try { ledgerWatch = fs.watch(ledgerRooms, () => kick()) } catch (e) { log(`fs.watch unavailable: ${e.code}`) }
  try {
    const { localMails } = await import('./ledger-local.mjs')
    return localMails()?.mails.filter(m => m.phase === 'open') ?? []
  } catch (e) { log(`ledger read failed: ${e.code ?? e.message}`); return [] }
}

async function tick() {
  const done = new Set(readJsonl(cfg.done).map(d => d?.id))
  const batch = []
  for (const m of [...readJsonl(cfg.inbox), ...await ledgerMails()]) {
    if (!m?.id || done.has(m.id)) continue
    const to = ownerOf(m)
    const { hold, after } = pausedBy(m, to)
    if (hold || (announced.has(m.id) && (after === null || announced.get(m.id) === after))) continue
    const risky = RISKY.test(String(m.body ?? ''))
    const reply = m.expects_reply === true ? '要回信' : m.expects_reply === false ? '只是告知' : '未說明'
    console.log(`NEW_MAIL id=${m.room ? idArg(m.id) : m.id.slice(0, 8)} to=${safeText(to, 40)} from=${safeText(m.from_node, 40)}${m.from_agent ? '/' + safeText(m.from_agent, 40) : ''} trust=${m.trust ?? '?'} ${reply}${m.room ? ' 群組=' + safeText(m.room, 40) : ''}${risky ? ' needs-user-approval' : ''} → node inbox.mjs`)
    try { appendDurable(cfg.announced, JSON.stringify({ id: m.id, ...(after === null ? {} : { after }) })) } catch (e) { log(`announce write failed: ${e.message}`); continue }
    announced.set(m.id, after)
    batch.push({ id: m.id, to_agent: to, trust: m.trust ?? null, needs_user_approval: risky })
  }
  if (batch.length && wakeUrl) {
    try {
      const r = await fetch(wakeUrl, {
        method: 'POST', signal: AbortSignal.timeout(15_000),
        headers: { 'content-type': 'application/json', ...(wakeToken ? { authorization: `Bearer ${wakeToken}` } : {}) },
        body: JSON.stringify({ event: 'new_mail', count: batch.length, mails: batch }),
      })
      let run = ''; try { run = (await r.json())?.run_id ?? '' } catch {}
      log(`wake POST status=${r.status}${run ? ' run=' + safeText(run, 40) : ''} count=${batch.length}`)
    } catch (e) { log(`wake POST failed: ${e.name}`) }
  }
}
let timer = null, running = false
const kick = () => { clearTimeout(timer); timer = setTimeout(async () => { if (running) return; running = true; try { await tick() } finally { running = false } }, 500) }
try { fs.watch(cfg.home, { persistent: true }, (_e, f) => { if (!f || f === 'inbox.jsonl') kick() }) } catch (e) { log(`fs.watch unavailable: ${e.code}`) }
setInterval(kick, 30_000)
kick()
