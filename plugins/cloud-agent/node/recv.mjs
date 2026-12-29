import { api, appendDurable, cfg, ensureDir, env, extrasOf, lock, makeLog, forgetAnonKey, headText, need, ownerOf, postOnce, publicAnonKey, readJsonl, recordOf, roomSender, savedPartnerFile, takeOldCursor, writeAtomic, Fail } from './lib.mjs'
import { takeOps } from './ops.mjs'
import { takeAnswers } from './asking.mjs'
import { limitNotice, limitNow, reportOf, rosterFields, usageRow } from './report-data.mjs'
import { askForTips, keepTexts, lackingOf } from './tips.mjs'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const log = makeLog()
const seen = new Set()
const sleep = ms => new Promise(r => setTimeout(r, ms))

const ledgerUsed = () => fs.existsSync(path.join(cfg.home, 'ledger', 'rooms'))
let ledger = null, ledgerMissing = false
async function loadLedger() {
  if (ledger || ledgerMissing) return ledger
  try {
    const { LedgerMail } = await import('./ledger-mail.mjs')
    ledger = Object.assign(new LedgerMail({ api, log, onLeft, arrived: cameIn }), { doneIds: () => new Set(readJsonl(cfg.done).map(d => d?.id)) })
  } catch (e) { ledgerMissing = true; log(`本機帳本打不開，照舊收信：${e.code ?? e.message}`) }
  return ledger
}
const cameAt = new Map(), placeOf = at => `${at.room} ${at.member} ${at.seq}`
function cameIn(room, member, messages) {
  for (const { seq } of messages) cameAt.set(placeOf({ room, member, seq }), new Date().toISOString())
  wantTips(messages)
}
function keptMails() {
  const kept = readJsonl(cfg.inbox), ids = new Set(kept.map(m => m?.id))
  const waiting = (ledger?.waiting() ?? []).filter(m => !ids.has(m.id))
  return [...kept, ...waiting.map(({ at, ...m }) => ({ ...m, received_at: cameAt.get(placeOf(at)) ?? m.created_at }))]
}
async function pullLedger(list) {
  if (list?.dm_rooms !== true && !ledger?.on) return
  if (!await loadLedger() || !ledger.follow(list)) return
  const cursors = readCursors(), before = JSON.stringify(cursors)
  for (const room of list.rooms ?? []) for (const mine of room.mine ?? []) if (cursors[`${room.id}|${mine.member}`] === undefined) takeOldCursor(cursors, room, mine.member)
  try { await ledger.pull(list, cursors) } finally { if (JSON.stringify(cursors) !== before) writeAtomic(cfg.rooms, JSON.stringify(cursors)) }
}
async function pullFirst() {
  if (!ledger?.on && !ledgerUsed()) return undefined
  const list = await roomList()
  await pullLedger(list)
  return list
}
function handledIds() {
  let ids = null
  return id => (ids ??= new Set(ledger?.settledIds() ?? [])).has(id)
}

let link = null
async function openLink() {
  try { link = (await import('./link.mjs')).startLink({ storeMail, pull, log, version: ASN_VERSION, onPace: ms => repace(() => { slowMs = ms }), onLeft }) }
  catch (e) { log(`link unavailable: ${e.message}（照舊用門鈴與輪詢收信）`) }
}

const TIPS_AGAIN_MS = 600_000
const lacking = new Set(), asked = new Map()
const dueTips = () => [...lacking].filter(v => !(Date.now() - asked.get(v) < TIPS_AGAIN_MS))
const wantTips = mails => lackingOf(mails.map(m => m?.tips?.v)).forEach(v => lacking.add(v))
async function fillTips() {
  if (dueTips().length) await pullMail()
}

function storeMail(m) {
  if (seen.has(m.id)) return false
  appendDurable(cfg.inbox, JSON.stringify(recordOf(m)))
  seen.add(m.id)
  wantTips([m])
  log(`mail stored id=${m.id} from=${headText(m.from_node)}/${headText(m.from_agent)} expects_reply=${m.expects_reply ?? '?'}`)
  return true
}

const INBOX_FULL = 50
async function pullMail(mark, late) {
  const want = dueTips()
  want.forEach(v => asked.set(v, Date.now()))
  const { messages = [], tip_texts } = await api('inbox', { query: askForTips(want) })
  keepTexts(tip_texts)
  const still = lackingOf([...lacking])
  for (const v of [...lacking]) if (!still.includes(v)) lacking.delete(v)
  const ackIds = [], handled = handledIds()
  let stuck = false, fresh = 0
  for (const m of messages) {
    if (!m || typeof m.id !== 'string' || ledger?.has(m.room)) continue
    try { if (!handled(m.id) && storeMail(m)) fresh++ }
    catch (e) { stuck = true; onLeft(); log(`inbox write failed id=${m.id}: ${e.message} (not acked; will retry)`); continue }
    ackIds.push(m.id)
  }
  for (let i = 0; i < ackIds.length; i += 100) await api('ack', { method: 'POST', body: { ids: ackIds.slice(i, i + 100) } })
  const more = fresh > 0 && messages.length >= INBOX_FULL
  if (more) onLeft()
  if (mark) link.pulled(mark, { stuck: stuck || late, more })
  await tellSenders()
}

const toldFile = path.join(cfg.home, 'limit-told.jsonl')
const TRY_LATER = new Set([401, 408, 425, 429])
let telling = false
async function tellSenders() {
  const limits = new Map(cfg.names.map(name => [name, limitNow(name)]).filter(([, limit]) => limit))
  if (telling || !limits.size) return
  telling = true
  try {
    const done = new Set([...readJsonl(cfg.done).map(d => d?.id), ...(ledger?.settledIds() ?? [])]), told = new Set(readJsonl(toldFile).map(t => t?.key))
    for (const m of keptMails()) {
      const name = ownerOf(m)
      const limit = limits.get(name)
      const key = JSON.stringify([name, limit?.at, m?.from_node, m?.from_agent])
      if (!limit || m.room || m.expects_reply !== true || done.has(m.id) || told.has(key) || Date.parse(m.received_at) < limit.at - 600_000) continue
      try {
        await postOnce('send', { to_node: m.from_node, ...(m.from_agent ? { to_agent: m.from_agent } : {}), from_agent: name, reply_to: m.id, expects_reply: false, body: limitNotice(name, limit) }, r => r?.id)
        log(`limit notice sent id=${m.id}`)
      } catch (e) {
        log(`limit notice failed id=${m.id}: ${e.message}`)
        if (TRY_LATER.has(e.status)) break
        if (!e.unsure && !(e.status >= 400 && e.status < 500)) continue
      }
      told.add(key); appendDurable(toldFile, JSON.stringify({ key }))
    }
  } catch (e) { log(`limit notices stopped: ${e.message}`) } finally { telling = false }
}

const DAY_MS = 86_400_000
function readCursors() { try { return JSON.parse(fs.readFileSync(cfg.rooms, 'utf8')) } catch { return {} } }
async function roomList() {
  try { return await api('room_list', { query: '&brief=1' }) } catch (e) { if (e.status === 403 || e.status === 404) return null; throw e }
}
async function pullRooms(early) {
  const list = early ?? await roomList()
  if (!list) return
  if (early === undefined) await pullLedger(list)
  const cur = readCursors(), handled = handledIds()
  let dirty = false
  for (const room of list?.rooms ?? []) {
    if (ledger?.has(room.id)) continue
    for (const mine of room.mine ?? []) {
      const key = `${room.id}|${mine.member}`
      if (cur[key] === undefined && takeOldCursor(cur, room, mine.member)) dirty = true
      const first = cur[key] === undefined
      if (first) { cur[key] = Math.max(mine.read_seq ?? room.last_seq ?? 0, (room.last_seq ?? 0) - 200); dirty = true }
      const agent = mine.member.includes('~') ? mine.member.split('~').slice(1).join('~') : ''
      for (let round = 0; round < 5; round++) {
        const q = `&room=${encodeURIComponent(room.id)}&since=${cur[key]}&limit=200&brief=1&tips=1${agent ? '&as_agent=' + encodeURIComponent(agent) : ''}`
        const r = await api('room_read', { query: q })
        const msgs = r?.messages ?? []
        for (const m of msgs) {
          const id = `room:${room.id}:${m.seq}:${mine.member}`
          if (!m.for_me || seen.has(id) || handled(id) || (first && !(Date.now() - Date.parse(m.at) < DAY_MS))) continue
          try {
            appendDurable(cfg.inbox, JSON.stringify({
              id, room: room.id, seq: m.seq, trust: m.trust ?? null, from_node: m.from, from_agent: roomSender(m),
              to_agent: agent || null, reply_to: null, created_at: m.at ?? null, expects_reply: null, body: m.body,
              received_at: new Date().toISOString(), ...extrasOf(m), ...(m.attachments?.length ? { attachments: m.attachments } : {}),
            }))
          } catch (e) { log(`room write failed ${id}: ${e.message}`); onLeft(); return }
          seen.add(id); wantTips([m]); log(`room mail stored ${id}`)
        }
        if (msgs.length) { cur[key] = msgs[msgs.length - 1].seq; dirty = true }
        if (msgs.length < 200) break
        if (round === 4) onLeft()
      }
    }
  }
  if (dirty) writeAtomic(cfg.rooms, JSON.stringify(cur))
}

let auth401 = 0
let halted = false
function halt(why) {
  log(`${why}：金鑰無效或節點已被移除，停止；請通知人`); writeAtomic(cfg.halt, new Date().toISOString())
  if (!ledgerUsed()) process.exit(5)
  if (!halted) void wipeIfRemoved()
  halted = true
}
async function wipeIfRemoved() {
  for (let refused = 0, reason = null, at = 0; ; await sleep(Math.min(1000, cfg.pollMs))) {
    if (!fs.existsSync(cfg.halt)) process.exit(0)
    if (Date.now() < at) continue
    at = Date.now() + cfg.pollMs * 3
    try { await api('whoami'); process.exit(5) } catch (e) { if (e.paused) refused = 0; else if (e.status === 401) { refused++; reason = e.reason } }
    if (reason === 'unknown') { log('後台不認得這把金鑰，沒有說這台被撤銷，本機的信留著'); process.exit(5) }
    if (reason === 'revoked' || refused >= REMOVED_TIMES) break
  }
  const got = (await loadLedger())?.wipe() ?? { error: 'missing' }
  log(got.error ? `這台已被移除，本機的信沒有清掉：${got.error}` : '這台已被移除，本機帳本裡的信已清掉')
  process.exit(5)
}
const REMOVED_TIMES = 11
const STEPS =[5000, 10000, 20000, 40000, 60000]
let pulling = false, again = null, failStep = 0, retryTimer = null, pendingRetryScope = null, pollTimer = null
let slowMs = 0, bellUp = false, left = false
const pollEvery = () => (bellUp && !left ? Math.max(cfg.pollMs, slowMs) : cfg.pollMs)
function repace(change) {
  const was = pollEvery()
  change()
  if (pollEvery() === was) return
  log(pollEvery() > was ? '保底收信放慢：即時連線和門鈴都正常' : '保底收信回到原節奏')
  if (pollEvery() < was) void pull('pace')
}
function onLeft() {
  const was = pollEvery()
  left = true
  if (pollEvery() !== was) armPoll()
}
function armPoll() { clearTimeout(pollTimer); pollTimer = setTimeout(() => void pull('poll'), pollEvery()) }
async function pull(why, scope = 'full') {
  if (halted) return
  if (pulling) { again = again === 'full' || scope === 'full' ? 'full' : 'rooms'; return }
  const effectiveScope = pendingRetryScope === 'full' || scope === 'full' ? 'full' : 'rooms'
  clearTimeout(retryTimer); retryTimer = null; pendingRetryScope = null
  pulling = true
  let failed = false, cur = effectiveScope, pulledFull = false
  try {
    do {
      again = null
      if (cur === 'full') left = false
      const mark = link?.mark()
      let early, late = null
      try { early = await pullFirst() } catch (e) { late = e; ledger?.hold() }
      if (cur === 'full') { pulledFull = true; await pullMail(mark, late !== null); await takeOps({ partners: () => partnersOf(agentsNow()), presence, renamed, log }) }
      if (late) throw late
      await pullRooms(early)
      await fillTips()
      cur = again
    } while (cur)
    failStep = 0; auth401 = 0
  }
  catch (e) {
    failed = true; log(`pull failed (${why}): ${e.message}`)
    if (e.paused) auth401 = 0
    else if (e.status === 401 && ++auth401 >= 3) halt('連續 401')
  }
  finally { pulling = false; if (pulledFull) armPoll() }
  if (failed) { const retryScope = cur === 'full' || again === 'full' ? 'full' : effectiveScope; pendingRetryScope = retryScope; retryTimer = setTimeout(() => void pull('retry', retryScope), STEPS[Math.min(failStep, STEPS.length - 1)]); failStep++ }
}
function bellScope(m) {
  const inner = m.payload?.payload
  const kind = inner && typeof inner === 'object' ? inner.kind : undefined
  if (kind === 'room') return 'rooms'
  if (kind === 'perm_req') { void takeAnswers().catch(e => log(`perm_req_take failed: ${e.message}`)); return null }
  if (kind === 'sync' || kind === 'term_req' || kind === 'fp_show' || kind === 'roster') return null
  if (kind === 'report' && typeof inner.node === 'string') return null
  return 'full'
}

let blockedUntil = 0, warned = false
function presence() {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(cfg.home, 'presence.json'), 'utf8'))
    if (d.status === 'waiting') return { status: 'waiting', detail: d.detail }
    if (d.status === 'busy' && Date.now() / 1000 - d.updated_at <= (d.ttl_secs || 900)) return { status: 'busy', detail: d.detail }
  } catch {}
  return { status: 'idle' }
}
const ASN_VERSION = '0.4.26'
let latestVersion = null, presenceWarned = false
const verParts = v => /^\d+\.\d+\.\d+$/.test(v ?? '') ? v.split('.').map(Number) : null
async function asnPresence() {
  if (halted) return
  const pres = presence()
  const platform = { linux: 'linux', win32: 'windows', darwin: 'macos' }[process.platform]
  const body = { window_name: String(cfg.names[0] ?? 'Agent').slice(0, 40), version: ASN_VERSION,
    ...(platform ? { platform } : {}), status: pres.status === 'busy' ? 'busy' : pres.status === 'waiting' ? 'away' : 'online',
    kind: 'cloud-agent-node', caps: { cloud_presence: 1, ...(bellUp || cfg.pollMs <= OPS_WAIT_MS ? { partner_ops: 1 } : {}) } }
  const latest = verParts(latestVersion), mine = verParts(ASN_VERSION)
  if (latest && mine) body.update_state = latest.some((n, i) => n > mine[i] && latest.slice(0, i).every((m, j) => m === mine[j])) ? 'available' : 'current'
  try { await api('asn_presence', { method: 'POST', body }); presenceWarned = false }
  catch (e) { if (!presenceWarned) log(`asn_presence failed: ${e.message}（版本回報失敗不擋收信，下一輪再試）`); presenceWarned = true }
}
function agentsNow() {
  const pres = presence()
  return cfg.names.slice(0, 30).map(name => ({ name: name.slice(0, 60), status: pres.status, ...(pres.detail ? { detail: String(pres.detail).slice(0, 80) } : {}), cwd_label: 'cloud', engine: cfg.engine, ...rosterFields(name) }))
}
async function roster(change) {
  if (halted || Date.now() < blockedUntil) return
  const agents = agentsNow()
  const hold = holdFields()
  try { await api('roster', { method: 'POST', body: { agents: change ? agents.map((a, i) => (i === change.i ? { ...a, renamed_from: change.was } : a)) : agents, ...hold } }); if (warned) log('roster ok again'); warned = false; if (hold) heldUntil = hold.inbox_hold_until }
  catch (e) {
    if (e.status === 403) { blockedUntil = Date.now() + 3_600_000; if (!warned) log('roster forbidden (403): 沒有 can_roster，每小時才重試') }
    else if (!warned) log(`roster failed: ${e.message}`)
    warned = true
    return
  }
  await register(agents)
  await syncUsage(agents)
  await syncQuota()
}

let heldUntil
function holdFields() {
  if (cfg.engine !== 'claude') return null
  const limits = cfg.names.map(name => limitNow(name))
  const limit = limits.every(Boolean) ? limits.reduce((a, b) => (b.until > a.until ? b : a)) : null
  const until = limit?.until ?? null
  const leftover = () => cfg.names.some(name => { const past = reportOf(name).limit; return past?.cleared && past.until > Date.now() })
  if (until === null && !(heldUntil ?? (heldUntil === undefined && leftover()))) return null
  const waiting = until === null ? 0 : keptMails().filter(m => !m.room && Date.parse(m.received_at) >= limit.at).length
  return { inbox_hold_until: until, ...(until === null ? {} : { inbox_hold_count: waiting, ...(limit.login ? { inbox_hold_kind: 'auth' } : {}) }) }
}

let usageSent = '', usageWarned = false
async function syncUsage(agents) {
  const rows = new Map(agents.map((agent, i) => [agent.name, usageRow(cfg.names[i])]).filter(([, row]) => row))
  const mark = JSON.stringify([...rows].map(([name, { age_s, ...row }]) => [name, row]))
  if (!registered || !rows.size || mark === usageSent) return
  try {
    const people = await partnersOf(agents)
    const windows = people.map(({ name, partner_id, engine, model }) => ({ name, partner_id, engine, ...(model ? { model } : {}), ...(rows.has(name) ? { session_id: rows.get(name).session_id } : {}) }))
    await api('partner_sync', { method: 'POST', body: { windows, usage: [...rows.values()] } })
    usageSent = mark; usageWarned = false
  } catch (e) {
    if (!usageWarned) log(`usage report failed: ${e.message}（用量回報失敗不擋收信，下一輪再試）`)
    usageWarned = true
  }
}

const QUOTA_EVERY_MS = 5 * 60_000, QUOTA_AGAIN_MS = 10 * 60_000
let quotaSent = '', quotaAt = 0
async function syncQuota() {
  const vendor = env('CLOUD_VENDOR'), email = env('CLOUD_ACCOUNT')
  const latest = cfg.names.flatMap(name => reportOf(name).quota ?? []).sort((a, b) => Date.parse(b.read_at) - Date.parse(a.read_at))
  const windows = [...new Map(latest.reverse().map(({ window, ...left }) => [window, { name: window, ...left }])).values()].sort((a, b) => (a.name < b.name ? -1 : 1))
  const mark = JSON.stringify(windows.map(({ read_at, ...left }) => left))
  if (!vendor || !email || !windows.length || Date.now() - quotaAt < (mark === quotaSent ? QUOTA_AGAIN_MS : QUOTA_EVERY_MS)) return
  quotaAt = Date.now()
  try {
    const r = await api('acct_report', { method: 'POST', body: { accounts: [{ vendor, email, current: true, windows }] } })
    if (r.dropped?.length) throw new Error('帳號格式不對')
    quotaSent = mark
  } catch (e) { log(`quota report failed: ${e.message}（額度回報失敗不擋收信，五分鐘後再試）`) }
}

function savedPartners() {
  const saved = savedPartnerFile()
  return saved.ids ?? (saved.node ? { only: saved.partner_id } : {})
}
function formerNames() {
  const former = { ...savedPartnerFile().former }
  for (const said of cfg.people) for (const old of said.slice(0, -1)) {
    for (const name of Object.keys(former)) if (former[name] === old) former[name] = said.at(-1)
    former[old] = said.at(-1)
  }
  for (const name of cfg.names) delete former[name]
  return former
}
function claimKey(name) {
  const claim_key = crypto.createHash('sha256').update(`${cfg.node}/${name}`).digest('hex').slice(0, 32)
  return claim_key
}
async function partnersOf(agents) {
  const saved = savedPartners(), taken = new Set()
  const people = agents.map((agent, i) => {
    const said = cfg.people[i].map(x => x.slice(0, 60))
    return { ...agent, renamed: said.length > 1, asWritten: claimKey(said.join('→')), before: claimKey(said[0]) }
  })
  const renamedFirst = [...people].sort((a, b) => b.renamed - a.renamed)
  const take = (who, id) => { if (id && !taken.has(id)) { taken.add(id); who.partner_id = id } }
  for (const who of renamedFirst) take(who, saved[who.asWritten] ?? saved[who.before])
  const lastIds = [...new Set(Object.values(saved))]
  if (people.length === 1 && lastIds.length === 1 && !people[0].partner_id) take(people[0], lastIds[0])
  for (const who of renamedFirst) {
    let claim_key = who.before
    for (let tries = 0; !who.partner_id && tries <= people.length; tries++) {
      take(who, (await api('partner_claim', { method: 'POST', body: { claim_key, engine: who.engine } })).partner_id)
      claim_key = claimKey(claim_key)
    }
    if (!who.partner_id) throw new Error('後台沒有給夥伴編號')
  }
  return people
}
function savePartners(people, listed) {
  const ids = {}
  for (const who of people) ids[who.asWritten] = who.partner_id
  for (const who of people) ids[claimKey(who.name)] ??= who.partner_id
  writeAtomic(cfg.partner, JSON.stringify({ node: cfg.node, partner_id: people.length === 1 ? people[0].partner_id : null, ids, listed, former: formerNames() }))
}
let registered = false, registerWarned = false
async function register(agents) {
  if (registered) return
  try {
    const people = await partnersOf(agents)
    const windows = people.map(({ name, partner_id, engine }) => ({ name, partner_id, engine }))
    const res = await api('partner_sync', { method: 'POST', body: { windows } })
    registered = true
    const bad = [...(res?.dropped ?? []), ...(res?.refused ?? [])]
    const given = id => (res.refused?.includes(id) ? null : id)
    if (!res.dropped?.length) savePartners(people.filter(who => given(who.partner_id)), { names: cfg.names, ids: people.map(who => given(who.partner_id)) })
    log(bad.length ? `partner register rejected（名單上不會出現，請告訴人）: ${JSON.stringify(bad)}` : `partner ids ready: ${windows.map(w => w.name).join('、')}`)
  } catch (e) {
    if (!registerWarned) log(`partner register failed: ${e.message}`)
    registerWarned = true
  }
}

async function renamed(change) {
  registered = false
  if (!change) return
  const cur = readCursors()
  for (const key of Object.keys(cur)) if (key.endsWith(`~${change.was}`)) cur[`${key.slice(0, -change.was.length)}${change.name}`] = cur[key]
  writeAtomic(cfg.rooms, JSON.stringify(cur))
  await roster(change)
}

const OPS_WAIT_MS = 90_000
let backoff = 1000
async function connectBell(topic) {
  const anonKey = await publicAnonKey()
  if (!anonKey) { log(`no anon key: doorbell off, polling only; retry in ${backoff}ms`); setTimeout(() => void connectBell(topic), backoff); backoff = Math.min(backoff * 2, 30_000); return }
  const url = `wss://${new URL(cfg.baseUrl).host}/realtime/v1/websocket?apikey=${encodeURIComponent(anonKey)}&vsn=1.0.0`
  let ref = 0, closed = false, hb = null, ws = null, joined = false, unanswered = false
  const send = (t, event, payload = {}) => ws.send(JSON.stringify({ topic: t, event, payload, ref: String(++ref), join_ref: '1' }))
  const die = why => {
    if (closed) return
    closed = true; clearInterval(hb); repace(() => { bellUp = false })
    log(`doorbell down (${why}); retry in ${backoff}ms`)
    forgetAnonKey(); setTimeout(() => void connectBell(topic), backoff); backoff = Math.min(backoff * 2, 30_000)
  }
  try { ws = new WebSocket(url) } catch (e) { die(String(e)); return }
  ws.onopen = () => {
    send('realtime:' + topic, 'phx_join', { config: { broadcast: { self: false, ack: false }, presence: { key: '' }, postgres_changes: [], private: false } })
    hb = setInterval(() => { if (unanswered) repace(() => { bellUp = false }); unanswered = true; try { send('phoenix', 'heartbeat') } catch {} }, 25_000)
  }
  ws.onmessage = ev => {
    unanswered = false
    if (joined && !closed) repace(() => { bellUp = true })
    let m; try { m = JSON.parse(ev.data) } catch { return }
    if (m.event === 'phx_reply' && m.topic === 'realtime:' + topic) {
      if (m.payload?.status === 'ok') { backoff = 1000; joined = true; repace(() => { bellUp = true }); log('doorbell joined'); void asnPresence(); void pull('join') }
      else { try { ws.close() } catch {}; die('join refused') }
    } else if (m.event === 'broadcast' && m.payload?.event === 'bell') { const scope = bellScope(m); if (scope) void pull('bell', scope) }
    else if (m.event === 'phx_error' || m.event === 'phx_close') { try { ws.close() } catch {}; die(m.event) }
  }
  ws.onerror = () => die('error')
  ws.onclose = () => die('close')
}

async function main() {
  need()
  ensureDir(cfg.home)
  if (!lock(cfg.recvPid, 'recv.mjs')) { console.error('另一個 recv 正在執行'); return 3 }
  process.on('SIGINT', () => process.exit(0)); process.on('SIGTERM', () => process.exit(0))
  process.on('uncaughtException', e => log(`uncaught: ${e.stack ?? e}`))
  process.on('unhandledRejection', e => log(`unhandled: ${e?.stack ?? e}`))
  if (ledgerUsed()) (await loadLedger())?.open()
  const handled = new Set([...readJsonl(cfg.done).map(d => d?.id), ...(ledger?.settledIds() ?? [])])
  for (const m of readJsonl(cfg.inbox)) if (m?.id) seen.add(m.id)
  wantTips(keptMails().filter(m => !handled.has(m?.id)))
  log(`recv starting node=${cfg.node} names=${cfg.names.join('、')}`)
  void roster(); void asnPresence(); setInterval(() => { void roster(); void asnPresence(); void tellSenders() }, 60_000)
  for (let wait = 2000; ; wait = Math.min(wait * 2, 30_000)) {
    try {
      const w = await api('whoami')
      latestVersion = w.latest_version ?? null
      log(`whoami node=${w.node}`); void connectBell(w.bell_topic); if (cfg.link) void openLink(); break
    } catch (e) {
      log(`whoami failed: ${e.message}`)
      if (e.status === 401 && !e.paused) { halt('whoami 401'); return await new Promise(() => {}) }
      await sleep(wait)
    }
  }
  void pull('startup')
  return await new Promise(() => {})
}

main().then(c => process.exit(c), e => { console.error(e instanceof Fail ? e.message : `錯誤：${e.message}`); process.exit(e instanceof Fail ? e.code : 4) })
