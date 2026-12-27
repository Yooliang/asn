import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { api, cfg, ensureDir, nameOf, writeAtomic } from './lib.mjs'
import { askingEnd, askingStart } from './doing.mjs'

const TEXT_MAX = 16_000, BUSY_WAIT_MS = 3000, LOOK_MS = 500, TAKE_MS = 4000
const answersDir = path.join(cfg.home, 'answers')
const answerFile = id => path.join(answersDir, `${id}.json`)
const wait = ms => new Promise(r => setTimeout(r, ms))
const DAY_MS = 86_400_000

function sweepOld() {
  for (const n of fs.readdirSync(answersDir)) {
    const file = path.join(answersDir, n)
    try { if (Date.now() - fs.statSync(file).mtimeMs > DAY_MS) fs.rmSync(file) } catch {}
  }
}

export async function takeAnswers() {
  const { requests = [], closed = [] } = await api('perm_req_take', { method: 'POST', body: {} })
  if (!requests.length && !closed.length) return
  ensureDir(answersDir); sweepOld()
  for (const r of requests) writeAtomic(answerFile(r.id), JSON.stringify({ choice: r.choice_n, hash: r.body_hash }))
  for (const c of closed) if (!fs.existsSync(answerFile(c.id))) writeAtomic(answerFile(c.id), JSON.stringify({ closed: true }))
}
function answerOf(id) {
  try { return JSON.parse(fs.readFileSync(answerFile(id), 'utf8')) } catch { return null }
}

async function create(body, deadline, stopped) {
  for (;;) {
    try { return await api('perm_req_create', { method: 'POST', body }) }
    catch (e) { if (e.code !== 'busy' || Date.now() + BUSY_WAIT_MS > deadline || stopped()) throw e }
    await wait(BUSY_WAIT_MS)
  }
}

const tell = (id, status, detail) => api('perm_req_result', { method: 'POST', body: { id, status, detail } }).catch(() => {})

export async function askOwner(said, { text, options, waitMs = 590_000 }) {
  const who = nameOf(said), deadline = Date.now() + waitMs
  const full = String(text), shown = full.slice(0, TEXT_MAX)
  const rows = options.map((o, i) => ({ n: i + 1, label: String(o.label).slice(0, 200), kind: o.kind ?? 'other' }))
  const hash = crypto.createHash('sha256').update(JSON.stringify([full, rows, crypto.randomUUID()])).digest('hex')
  let creating = null, over = false
  const giveUp = () => {
    over = true
    void Promise.race([Promise.resolve(creating).catch(() => null), wait(5000)]).then(made => made && tell(made.id, 'cancelled', '夥伴那邊已經不用回答了'))
      .finally(() => { askingEnd(nameOf(who), asking); process.exit(0) })
  }
  process.once('SIGTERM', giveUp); process.once('SIGINT', giveUp)
  const asking = askingStart(who)
  try {
    creating = create({ window_name: who, prompt_text: shown, complete: shown.length === full.length, full_len: full.length, options: rows.map(({ n, label }) => ({ n, label })), options_full: rows, risk: { codes: [], uncertain: true }, hash }, deadline, () => over)
    const made = await creating, open = made.id
    const last = Math.min(deadline, Date.parse(made.expires_at) || deadline)
    let takeAt = Date.now() + TAKE_MS
    while (!over && Date.now() < last) {
      const got = answerOf(open)
      if (got) {
        fs.rmSync(answerFile(open), { force: true })
        const picked = got.closed || got.hash !== hash ? null : rows.find(o => o.n === got.choice)
        await tell(open, picked ? 'done' : 'failed', picked ? '' : '這次的回答對不上，沒有照做')
        return picked ? picked.n - 1 : null
      }
      if (Date.now() >= takeAt) { await takeAnswers().catch(() => {}); takeAt = Date.now() + TAKE_MS } else await wait(LOOK_MS)
    }
    if (over) return await new Promise(() => {})
    await tell(open, 'cancelled', '等太久，沒有回答')
    return null
  } finally {
    if (!over) { process.off('SIGTERM', giveUp); process.off('SIGINT', giveUp); askingEnd(nameOf(who), asking) }
  }
}
