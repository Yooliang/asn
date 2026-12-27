import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mountComponent } from '../helpers/render.mjs'
import { linkWorld, settle } from '../helpers/web-link-rig.mjs'
import { fakes, mine, mine2, theirs } from '../helpers/desk-ask-rig.mjs'
import { LINK_DEFAULTS } from '../../ui/lib/link/link-core.mjs'
import { neverBack } from '../../ui/lib/core/clock-back.mjs'
import { createHistory, HISTORY_COOLDOWN_MS } from '../../ui/lib/term/term-history.mjs'
import { createDeskAskApi } from '../../ui/lib/notice/desk-ask-api.mjs'

const warm = mountComponent({ render: () => null })
globalThis.Vue = warm.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { AsnWebPinGate } = await import('../../ui/parts/web-pin-gate.mjs')
warm.unmount()

const HOUR = 3_600_000
const wall = t => { const real = Date.now; let at = 1_800_000_000_000; Date.now = () => at; t.after(() => { Date.now = real }); return { now: () => at, back: () => { at -= HOUR }, pass: ms => { at += ms } } }

const link = (name, fn) => test(name, async () => {
  const w = linkWorld()
  try {
    const tab = w.tab()
    await settle()
    await w.sockets[0].accept()
    await settle()
    await fn(w, tab)
  } finally { w.end() }
})

link('#8495 網頁的常駐連線斷了、時鐘又往回一小時：照原本的節奏重新連線', async (w, tab) => {
  await tab.time.pass(1000)
  w.sockets[0].drop(1006)
  tab.time.setBack(HOUR)
  await tab.time.pass(3 * LINK_DEFAULTS.backoffMs)
  assert.equal(w.sockets.length, 2)
})

link('#8495 時鐘往回之後連線沒有回應：照原本的時間發現，換一條', async (w, tab) => {
  await tab.time.pass(1000)
  tab.time.setBack(HOUR)
  w.pong = false
  await tab.time.pass((LINK_DEFAULTS.pingMisses + 2) * LINK_DEFAULTS.pingMs)
  assert.ok(w.sockets.length > 1)
})

test('#8495 不會倒退的時鐘：往回撥時接著原本的走，之後照常', () => {
  let at = 1000
  const now = neverBack(() => at)
  const seen = [now()]
  for (const next of [1500, 500, 700, 2000]) { at = next; seen.push(now()) }
  assert.deepEqual(seen, [1000, 1500, 1500, 1700, 3000])
})

test('#8495 時鐘往回：終端往上捲，讀不到的那次冷卻過了照樣再讀', () => {
  const h = createHistory()
  h.failed(h.request(HOUR), HOUR)
  assert.equal(h.request(HOUR + HISTORY_COOLDOWN_MS - 1), 0)
  assert.ok(h.request(0) > 0)
})

test('#8495 時鐘往回：剛回答過的詢問框又跳出來照樣看得到；等別台的結果也不會多問一小時', async () => {
  let at = 2 * HOUR
  const f = fakes(), api = createDeskAskApi({ friend: () => mine, selfNode: () => 'me', local: f.local, remote: f.remote, now: () => at })
  const [row] = (await api.permReqList()).requests
  await api.permReqDecide({ id: row.id, hash: row.body_hash, choiceN: 1 })
  assert.equal((await api.permReqList()).requests.length, 0, '剛回答完先不重複跳')
  at -= HOUR
  assert.equal((await api.permReqList()).requests.length, 1)

  const g = fakes()
  g.world.requests = []
  let who = theirs
  const far = createDeskAskApi({ friend: () => who, selfNode: () => 'me', local: { offer: async () => null }, remote: g.remote, now: () => at })
  await far.permReqDecide({ id: 'r1', approve: true })
  who = mine2
  await far.permReqList()
  assert.equal(g.seen.listed, 1, '等結果時要問')
  at -= HOUR
  await far.permReqList()
  assert.equal(g.seen.listed, 1)
})

test('#8495 時鐘往回：跳到引用的那則之後，往上捲照樣讀更早的訊息', async t => {
  const c = wall(t), asked = []
  globalThis.Vue = warm.Vue
  const log = Array.from({ length: 20 }, (_, i) => ({ k: 'them', id: `m${i + 5}`, seq: i + 5, t: c.now() - HOUR + i, text: `第 ${i + 5} 則`, who: '小明', ...(i === 15 ? { reply: { seq: 6, author: '阿華', excerpt: '第 6 則' } } : {}) }))
  const friend = { id: 'room:g1', nick: '專案群', status: 'online', room: true, group: true, node: '', mentionable: [], marks: {}, spk: {}, partners: {}, lastSeq: 24 }
  const m = mountComponent(ChatPane, { friend, log, noBar: true, loadOlder: async (id, o) => { asked.push(o ?? {}); return { more: true } } }, { globals: { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} } })
  t.after(() => m.unmount())
  const box = m.find('.msgs')
  let top = 900
  Object.defineProperties(box, { scrollTop: { configurable: true, get: () => top, set: v => { top = v } }, scrollHeight: { configurable: true, get: () => 2000 }, clientHeight: { configurable: true, get: () => 400 } })
  for (const el of m.findAll('[data-i]')) el.scrollIntoView = () => {}
  const scroll = async v => { top = v; box.dispatchEvent(new m.window.Event('scroll')); for (let i = 0; i < 6; i++) await m.nextTick() }
  await scroll(900)
  asked.length = 0
  c.pass(10)
  await m.trigger(m.find('.quote'), 'click')
  await scroll(0)
  assert.equal(asked.length, 0, '跳過去的動畫中不讀')
  c.back()
  await scroll(900)
  await scroll(0)
  assert.ok(asked.length > 0)
})

test('#8495 時鐘往回：PIN 錯太多次的倒數不會變成一小時，照樣可以再試', async t => {
  const c = wall(t)
  globalThis.Vue = warm.Vue
  t.mock.timers.enable({ apis: ['setInterval'] })
  const none = async () => {}
  const m = mountComponent(AsnWebPinGate, { kind: 'wait', seconds: 300, save: none, open: none, forget: none, leave: none })
  t.after(() => m.unmount())
  const beat = async () => { c.pass(1000); t.mock.timers.tick(1000); await m.nextTick() }
  await beat()
  assert.match(m.container.innerHTML, /5 分鐘後再試/)
  c.back(); await beat()
  assert.doesNotMatch(m.container.innerHTML, /分鐘後再試/)
})

const NOW = String.raw`(?:\bnow\(\)|(?<![.\w])(?:now|t)\b)`, END = String.raw`(?:[uU]ntil|[dD]eadline|[eE]xpiresAt|\bstop|retry_at|nextPingAt|reconnectAt)\b`
const UNTIL = [new RegExp(String.raw`${NOW}\s[<>]=?\s[\w.]*${END}`), new RegExp(String.raw`${END}\s[<>]=?\s(?:[\w.]+\.)?${NOW}`)]
const compares = l => UNTIL.some(re => re.test(l))
const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? (e.name === 'vendor' ? [] : files(path.join(dir, e.name))) : /\.m?js$/.test(e.name) ? [path.join(dir, e.name)] : [])

test('#8495 守門認得的寫法：正著比、反過來比都算；sinceMs 不算', () => {
  for (const l of ['if (Date.now() < holdUntil) return', 'if (now < coolUntil) return 0', 'if (sent && t < sent.until) return', 'computed(() => until > now())', 'if (item.deadline <= Date.now()) drop()']) assert.ok(compares(l), l)
  for (const l of ['if (sinceMs(heldAt, Date.now()) < holdMs) return', 'const left = until - now()', 'if (m.t < sinceAt) continue']) assert.ok(!compares(l), l)
})

test('#8495 守門：「到幾點之前不要做」改記開始時間，用 sinceMs；留著的每一處都要寫明為什麼', () => {
  const root = fileURLToPath(new URL('../../ui/', import.meta.url)), hits = {}, kept = {}
  for (const f of files(root)) {
    const n = fs.readFileSync(f, 'utf8').split('\n').filter(compares).length
    if (n) hits[path.relative(root, f).split(path.sep).join('/')] = n
  }
  for (const list of Object.values(JSON.parse(fs.readFileSync(fileURLToPath(new URL('../golden/clock-until-kept.json', import.meta.url)), 'utf8')))) for (const [f, n] of Object.entries(list)) kept[f] = (kept[f] ?? 0) + n
  assert.deepEqual(hits, kept, '時鐘往回撥時，到期時間會變得很遠；記開始時間，用 app/ui/lib/core/paced-query.mjs 的 sinceMs。真的該留的，改 app/test/golden/clock-until-kept.json 對應原因底下的數字')
})
