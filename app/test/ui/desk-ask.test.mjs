// 電腦對話裡的選項框（asn#2439）：問誰、送給誰、保護有沒有接上。真的跑清單轉接與詢問狀態。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { ARM_MS, POLL_MS, normalizeList, resultOf } from '../../ui/lib/notice/perm-ask.mjs'
import { BELL_ASKS } from '../../ui/lib/notice/desk-hands.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { REDRAW_MS, SENT_MS, createDeskAskApi } from '../../ui/lib/notice/desk-ask-api.mjs'
import { LOCAL_ASK_MS, createDeskAsk } from '../../ui/lib/notice/desk-ask.mjs'
import { createReloginWatch } from '../../ui/lib/account/relogin-bar.mjs'
import { pageScreen, windowScreen } from '../../ui/shells/page-screen.mjs'

const H = 'a'.repeat(64)
const PID = 'p_' + '1'.repeat(20)
const PID2 = 'p_' + '2'.repeat(20)
const REMOTE_ID = '11111111-2222-3333-4444-555555555555'
const waiting = STUCK_SCREENS.find(s => s.code === 'permission').label
const mine = { id: 'f1', nick: '小乙', node: 'me', partnerId: PID, status: 'online' }
const mine2 = { id: 'f2', nick: '小丙', node: 'me', partnerId: PID2, status: 'online' }
const theirs = { id: 'f3', nick: '小丁', node: 'w', partnerId: PID, status: 'online', psm: waiting }
const offer = () => ({ window_name: '小乙', prompt_text: 'Do you want?', complete: true, options: [{ n: 1, label: 'Yes' }, { n: 3, label: 'No' }], hash: H })
const remoteRow = (over = {}) => ({ id: REMOTE_ID, node: 'w', partner_id: PID, window_name: '小丁', prompt_text: 'Do you want?', complete: true, options: [{ n: 1, label: 'Yes' }], body_hash: H, expires_at: new Date(Date.now() + 600_000).toISOString(), ...over })
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

function fakes({ chooseError = '' } = {}) {
  const seen = { offered: [], chosen: [], listed: 0, decided: [] }
  const world = { offer: offer(), requests: [remoteRow()], recent: [] }
  const local = {
    offer: async id => { seen.offered.push(id); return world.offers?.[id] ?? world.offer },
    choose: async (...a) => { seen.chosen.push(a); if (chooseError) throw chooseError },
  }
  const remote = {
    permReqList: async () => { seen.listed++; return { requests: world.requests, recent: world.recent } },
    permReqDecide: async a => { seen.decided.push(a) },
  }
  return { seen, world, local, remote }
}

function api(opts) {
  const f = fakes(opts)
  const at = { friend: mine, now: Date.now() }
  const a = createDeskAskApi({ friend: () => at.friend, selfNode: () => 'me', local: f.local, remote: f.remote, now: () => at.now })
  const rows = async () => normalizeList(await a.permReqList())
  return { ...f, at, a, rows }
}

test('自己這台的夥伴只問本機，回的列過得了清單檢查；按了送本機、不碰後台', async () => {
  const { a, seen, rows } = api()
  const [row] = await rows()
  assert.equal(row.partnerId, PID)
  assert.equal(row.hash, H)
  await a.permReqDecide({ id: row.id, choiceN: 1, hash: row.hash })
  assert.deepEqual(seen.chosen, [[PID, H, 1]])
  assert.deepEqual([seen.listed, seen.decided.length], [0, 0], '本機的框和後台無關')
  assert.equal(resultOf(await a.permReqList(), row.id)?.ok, true)
})

test('兩位內容一樣的框編號不同；本機沒送成要帶原因回來', async () => {
  const { a, at, rows } = api({ chooseError: '提示內容變了，沒有送出' })
  const [first] = await rows()
  at.friend = mine2
  const [second] = await rows()
  assert.notEqual(first.id, second.id)
  await a.permReqDecide({ id: second.id, choiceN: 1, hash: H })
  const r = resultOf(await a.permReqList(), second.id)
  assert.equal(r.ok, false)
  assert.match(r.text, /提示內容變了/)
})

test('剛送出、畫面還沒更新時不再放同一個框；過了那段時間還在就再放', async () => {
  const { a, at, rows } = api()
  const [row] = await rows()
  await a.permReqDecide({ id: row.id, choiceN: 1, hash: H })
  assert.deepEqual(await rows(), [])
  at.now += SENT_MS + 1
  assert.equal((await rows()).length, 1)
})

test('一次讀不到不算框沒了，持續讀不到才算', async () => {
  const { world, at, rows } = api()
  assert.equal((await rows()).length, 1)
  world.offer = null
  at.now += REDRAW_MS - 1
  assert.equal((await rows()).length, 1)
  at.now += 2
  assert.deepEqual(await rows(), [])
})

test('框讀不到之後按下去，本機的編號也絕不送後台', async () => {
  const { a, world, at, seen, rows } = api()
  const [row] = await rows()
  world.offer = null
  at.now += REDRAW_MS + 1
  await rows()
  await a.permReqDecide({ id: row.id, choiceN: 1, hash: H })
  assert.equal(seen.decided.length, 0)
  assert.equal(seen.chosen.length, 1)
})

test('別台的夥伴：停著等人選才問後台，只拿那一位的，按了走後台', async () => {
  const { a, at, world, seen, rows } = api()
  at.friend = { ...theirs, psm: '' }
  assert.deepEqual(await rows(), [])
  assert.equal(seen.listed, 0, '沒在等就不問')
  at.friend = theirs
  world.requests = [remoteRow(), remoteRow({ id: REMOTE_ID.replace(/5$/, '6'), partner_id: PID2 }), remoteRow({ id: REMOTE_ID.replace(/5$/, '7'), node: 'me' })]
  assert.deepEqual((await rows()).map(r => r.id), [REMOTE_ID])
  await a.permReqDecide({ id: REMOTE_ID, choiceN: 1, hash: H })
  assert.deepEqual(seen.decided, [{ id: REMOTE_ID, choiceN: 1, hash: H }])
  assert.equal(seen.chosen.length, 0)
  at.friend = mine   // 按完改看自己這台的夥伴，別台那筆的結果仍要問得到
  world.recent = [{ id: REMOTE_ID, status: 'done' }]
  assert.equal(resultOf(await a.permReqList(), REMOTE_ID)?.ok, true)
  const before = seen.listed
  await a.permReqList()
  assert.equal(seen.listed, before, '結果拿到就不再問後台')
})

function start(t, { friend = mine, roster = null, signedIn = () => true, covered = () => false, termOn = false, hands = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() })
  const f = fakes()
  const said = [], toggled = [], offs = [], bells = []
  const hub = { on: (evt, fn) => { if (evt === 'relay-bell') bells.push(fn) } }
  const pane = { termBar: { ready: true, on: termOn }, toggleTerm: () => toggled.push(1), scrollDown: () => {} }
  const win = { shown: true }
  const screen = windowScreen({
    visible: pageScreen.visible, covered,
    onVisibility: fn => { pageScreen.onVisibility(fn); offs.push(() => document.removeEventListener('visibilitychange', fn)) },
    onBlur: fn => { pageScreen.onBlur(fn); offs.push(() => window.removeEventListener('blur', fn)) },
  }, async () => win.shown)
  let ask, current, list
  const m = mountComponent({
    setup() {
      current = globalThis.Vue.shallowRef(friend)
      list = globalThis.Vue.shallowRef(roster)
      ask = createDeskAsk({ friend: () => current.value, friends: () => list.value ?? [current.value], selfNode: () => 'me', signedIn, screen, pane: () => pane, local: f.local, remote: f.remote, say: x => said.push(x), hub, hands })
      return () => null
    },
  })
  t.after(() => { offs.forEach(off => off()); m.unmount() })
  const tick = async ms => { t.mock.timers.tick(ms); await flush() }
  const bell = async p => { for (const fn of bells) fn(p); await flush() }
  const show = async next => { current.value = next; await flush() }
  const rosterIs = async next => { list.value = next; await flush() }
  return { ...f, ask, said, toggled, tick, bell, show, rosterIs, win }
}

test('名單大手（#3087）：看過是紅的那位，切走後還在等就維持紅；不等了就忘掉、拿到一般請求就照請求', async t => {
  const other = { ...theirs, id: 'f4', partnerId: PID2 }
  const a = start(t, { friend: theirs, roster: [theirs, other] })
  a.world.requests = [remoteRow({ complete: false })]
  await a.bell()
  assert.equal(a.ask.handOf(theirs), 'danger')
  await a.show(other)
  await a.bell()
  assert.deepEqual([a.ask.handOf(theirs), a.ask.handOf(other)], ['danger', 'normal'], '手上只剩正在看那位的請求')
  await a.rosterIs([{ ...theirs, psm: '' }, other])
  await a.rosterIs([theirs, other])
  assert.equal(a.ask.handOf(theirs), 'normal', '中間不等了，下一個框重新看')
  a.world.requests = [remoteRow({ complete: false })]
  await a.show(theirs)
  await a.bell()
  a.world.requests = [remoteRow({ id: REMOTE_ID.replace(/5$/, '8') })]
  await a.bell()
  await a.tick(30_000)
  await a.show(other)
  await a.bell()
  assert.equal(a.ask.handOf(theirs), 'normal', '換成一般的框，不沿用之前的紅')
})

// #3101 名單上沒點開的夥伴：紅黃要和點進去的框一致
const own1 = { ...mine, psm: waiting }
const own2 = { ...mine2, psm: waiting }
const away1 = { ...theirs }
const away2 = { ...theirs, id: 'f4', partnerId: PID2 }
const RED_ID = REMOTE_ID.replace(/5$/, '9')
// 一輪一輪走：同一次快轉裡的非同步工作要等快轉完才跑
const rounds = async (a, n = 1) => { for (let i = 0; i < n; i++) await a.tick(LOCAL_ASK_MS) }
const HALF_MINUTE = POLL_MS / LOCAL_ASK_MS

test('#3101 自己這台沒點開的：照框的內容分紅黃，不打後台', async t => {
  const a = start(t, { friend: null, roster: [own1, own2], hands: true })
  a.world.offers = { [PID]: { ...offer(), complete: false }, [PID2]: offer() }
  await rounds(a)
  assert.deepEqual([a.ask.handOf(own1), a.ask.handOf(own2)], ['danger', 'normal'])
  assert.equal(a.seen.listed, 0)
  a.world.offers = { [PID]: offer(), [PID2]: offer() }
  await rounds(a)
  assert.equal(a.ask.handOf(own1), 'normal', '換成一般的框就轉回黃')
})

test('#3101 別台沒點開的：一次拿全部分紅黃；同一位換了框，門鈴一響跟著換', async t => {
  const a = start(t, { friend: null, roster: [away1, away2], hands: true })
  a.world.requests = [remoteRow({ complete: false }), remoteRow({ id: RED_ID, partner_id: PID2 })]
  await rounds(a)
  assert.deepEqual([a.ask.handOf(away1), a.ask.handOf(away2), a.seen.listed], ['danger', 'normal', 1])
  a.world.requests = [remoteRow(), remoteRow({ id: RED_ID, partner_id: PID2, complete: false })]
  await a.bell()
  await rounds(a, HALF_MINUTE)
  assert.deepEqual([a.ask.handOf(away1), a.ask.handOf(away2), a.seen.listed], ['normal', 'danger', 2])
})

test('#3101 門鈴的上限：同一批最多再問三次、兩次至少隔半分鐘；在等的人變了才歸零', async t => {
  const a = start(t, { friend: null, roster: [away1], hands: true })
  a.world.requests = []
  await rounds(a)
  assert.equal(a.seen.listed, 1)
  await a.bell()
  await rounds(a, HALF_MINUTE - 2)
  assert.equal(a.seen.listed, 1, '半分鐘內不再問')
  await rounds(a, 2)
  assert.equal(a.seen.listed, 2)
  for (let i = 0; i < 8; i++) { await a.bell(); await rounds(a, HALF_MINUTE) }
  assert.equal(a.seen.listed, 1 + BELL_ASKS)
  await a.rosterIs([{ ...away1, psm: `背景工作 1 件・${waiting}` }])
  await a.bell()
  await rounds(a, HALF_MINUTE)
  assert.equal(a.seen.listed, 1 + BELL_ASKS, '同一位只是畫面字變了，不歸零')
  await a.rosterIs([away1, away2])
  await rounds(a, HALF_MINUTE)
  assert.equal(a.seen.listed, 2 + BELL_ASKS, '多了一位：問一次')
  for (let i = 0; i < 8; i++) { await a.bell(); await rounds(a, HALF_MINUTE) }
  assert.equal(a.seen.listed, 2 + BELL_ASKS * 2)
})

test('#3101 沒人在等：門鈴怎麼響都不問', async t => {
  const a = start(t, { friend: null, roster: [{ ...own1, psm: '' }, { ...away1, psm: '' }], hands: true })
  for (let i = 0; i < 4; i++) { await a.bell(); await rounds(a, HALF_MINUTE) }
  assert.deepEqual([a.seen.listed, a.seen.offered], [0, []])
})

test('#3101 視窗藏著不問；叫回來才問', async t => {
  const a = start(t, { friend: null, roster: [own1, away1], hands: true })
  a.win.shown = false
  for (let i = 0; i < 4; i++) { await a.bell(); await rounds(a, HALF_MINUTE) }
  assert.deepEqual([a.seen.listed, a.seen.offered], [0, []])
  a.win.shown = true
  await rounds(a)
  assert.deepEqual([a.seen.listed, a.seen.offered], [1, [PID]])
})

test('#3101 收信、名單的門鈴不算', async t => {
  const a = start(t, { friend: null, roster: [away1], hands: true })
  await rounds(a)
  for (const kind of ['mail', 'roster']) { await a.bell({ kind }); await rounds(a, HALF_MINUTE) }
  assert.equal(a.seen.listed, 1)
})

test('#3101 沒登入不問後台', async t => {
  const a = start(t, { friend: null, roster: [away1], signedIn: () => false, hands: true })
  await rounds(a, HALF_MINUTE)
  assert.equal(a.seen.listed, 0)
})

test('#3101 沒有名單的對話視窗不另外拿', async t => {
  const a = start(t, { friend: null, roster: [own1, away1] })
  await rounds(a, HALF_MINUTE)
  assert.deepEqual([a.seen.listed, a.seen.offered], [0, []])
})

test('#3101 問的期間那位已經選完：下一個框不沿用', async t => {
  const a = start(t, { friend: null, roster: [away1], hands: true })
  a.remote.permReqList = async () => {
    void a.rosterIs([{ ...away1, psm: '' }])   // 名單在回應回來前就換了
    return { requests: [remoteRow({ complete: false })], recent: [] }
  }
  await rounds(a, 2)
  await a.rosterIs([away1])
  assert.equal(a.ask.handOf(away1), 'normal')
})

test('#3101 看過一般的框、離開後同一位又跳要小心的：名單轉紅', async t => {
  const a = start(t, { friend: away1, roster: [away1], hands: true })
  await a.bell({ kind: 'mail' })
  await rounds(a)
  await a.show(null)
  a.world.requests = [remoteRow({ id: RED_ID, complete: false })]
  await a.bell()
  await rounds(a, HALF_MINUTE)
  await a.rosterIs([{ ...away1 }])
  await rounds(a, HALF_MINUTE)
  assert.equal(a.ask.handOf(away1), 'danger')
})

test('換去看別則再回來：框重新出現、要重新等延遲啟用', async t => {
  const a = start(t)
  await a.tick(LOCAL_ASK_MS)
  await a.tick(ARM_MS)
  assert.ok(a.ask.askBody.value, '框出來而且可以按了')
  a.world.offer = null
  await a.show(mine2)
  assert.equal(a.ask.askBody.value, null)
  a.world.offer = offer()
  await a.show(mine)
  assert.ok(a.ask.askBody.value, '回來框還在')
  a.ask.askBody.value.acts.press({ n: 1, hold: false })
  await flush()
  assert.deepEqual(a.seen.chosen, [], '剛回來不能馬上按下去')
  await a.tick(ARM_MS)
  a.ask.askBody.value.acts.press({ n: 1, hold: false })
  await flush()
  assert.deepEqual(a.seen.chosen, [[PID, H, 1]])
})

test('視窗藏起來（系統匣、縮小）就不問後台；叫回來馬上再問', async t => {
  const a = start(t, { friend: theirs })
  a.win.shown = false
  await a.tick(LOCAL_ASK_MS)
  await a.bell()
  await a.tick(30_000)
  assert.equal(a.seen.listed, 0)
  assert.equal(a.ask.askBody.value, null)
  a.win.shown = true
  await a.tick(LOCAL_ASK_MS)
  assert.ok(a.ask.askBody.value, '叫回來就拿到框')
})

test('框開著時視窗藏起來：停止向後台查那一筆', async t => {
  const a = start(t, { friend: theirs })
  await a.bell()
  assert.ok(a.ask.askBody.value)
  a.win.shown = false
  await a.tick(LOCAL_ASK_MS)
  const before = a.seen.listed
  for (let i = 0; i < 6; i++) await a.tick(5_000)
  assert.equal(a.seen.listed, before)
})

test('問不到視窗狀態時照原本的答案，只記一次', async t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const screen = windowScreen({ visible: () => true, onVisibility: () => {} }, async () => { throw new Error('沒有這個指令') })
  await screen.refresh()
  await screen.refresh()
  assert.equal(screen.visible(), true)
  assert.equal(warn.mock.callCount(), 1)
})

test('別台把框傳上來敲門鈴：馬上放框，不等下一輪', async t => {
  const a = start(t, { friend: theirs })
  a.world.requests = []
  await a.tick(500)
  assert.equal(a.ask.askBody.value, null)
  a.world.requests = [remoteRow()]
  await a.bell()
  assert.ok(a.ask.askBody.value, '門鈴一響就拿到框')
})

test('看著自己這台的夥伴：框自己出來；剛出來按不下去，等過延遲啟用才送', async t => {
  const { ask, seen, tick } = start(t)
  await tick(LOCAL_ASK_MS)
  assert.ok(ask.askBody.value, '框出來了')
  await tick(500)
  ask.askBody.value.acts.press({ n: 1, hold: false })
  await flush()
  assert.deepEqual(seen.chosen, [], '半秒內不能按')
  await tick(ARM_MS - 500)
  ask.askBody.value.acts.press({ n: 1, hold: false })
  await flush()
  assert.deepEqual(seen.chosen, [[PID, H, 1]])
})

test('有對話框蓋著、或正在看終端時不放框', async t => {
  const a = start(t, { covered: () => true })
  await a.tick(LOCAL_ASK_MS)
  assert.equal(a.ask.askBody.value, null)
})

test('正在看終端時不放框', async t => {
  const a = start(t, { termOn: true })
  await a.tick(LOCAL_ASK_MS)
  assert.equal(a.ask.askBody.value, null)
})

test('沒登入：自己這台的框照樣能用，別台的不問後台', async t => {
  const a = start(t, { signedIn: () => false })
  await a.tick(LOCAL_ASK_MS)
  assert.ok(a.ask.askBody.value)
})

test('沒登入看別台的夥伴不問後台', async t => {
  const a = start(t, { friend: theirs, signedIn: () => false })
  await a.tick(30_000)
  assert.equal(a.seen.listed, 0)
})

test('信任資料夾那類（awaiting）一樣出框：有請求給選項', async t => {
  const a = start(t, { friend: { ...mine, awaiting: true } })
  await a.tick(LOCAL_ASK_MS)
  assert.equal(a.ask.askBox.value.mode, 'choose')
})

test('awaiting 但拿不到請求：框還是要有地方可去', async t => {
  const a = start(t, { friend: { ...mine, awaiting: true } })
  a.world.offer = null
  await a.tick(LOCAL_ASK_MS)
  assert.ok(['open', 'away'].includes(a.ask.askBox.value?.mode), a.ask.askBox.value?.mode)
})

test('「開啟終端選擇」只開不關', async t => {
  const closed = start(t)
  closed.ask.openAskTerm()
  assert.equal(closed.toggled.length, 1)
})

test('登入狀態由重新登入的那一份提供', async () => {
  let signed = true
  const w = createReloginWatch({ status: async () => ({ signed_in: signed }), canSkipLogin: () => true })
  assert.equal(w.st.signedIn, false, '還沒查到當沒登入')
  await w.refresh()
  assert.equal(w.st.signedIn, true)
  signed = false
  await w.refresh()
  assert.equal(w.st.signedIn, false)
})

test('畫面上有對話框就算蓋著', t => {
  const m = mountComponent({ setup: () => () => null })
  t.after(() => m.unmount())
  for (const cls of ['dlg-back', 'partner-dlg-back']) {
    assert.equal(pageScreen.covered(), false)
    const el = m.document.createElement('div')
    el.setAttribute('class', cls)
    m.document.body.appendChild(el)
    assert.equal(pageScreen.covered(), true, cls)
    m.document.body.removeChild(el)
  }
})

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const call = (src, name) => { const from = src.indexOf(`${name}({`, src.indexOf(`= ${name}({`)); return src.slice(from, src.indexOf('\n    })', from)) }

test('守門：手機頁有接「密碼框蓋著」與「有沒有登入」', () => {
  const wiring = call(read('pages/m/use-ops-requests.mjs'), 'createAskSession')
  assert.match(wiring, /signedIn: \(\) => acct\.value\.signed_in/)
  assert.match(wiring, /blocked: \(\) => !!sec\.cur/)
})

test('守門：電腦兩頁有接畫面（對話框蓋著）與登入狀態', () => {
  const list = read('pages/list/list.js'), merged = read('pages/list/use-desk-ask.mjs'), chat = read('pages/chat/chat.js')
  assert.match(list, /useDeskAsk\(\{[^}]*signedIn: \(\) => reloginBar\.signedIn/)
  assert.match(merged, /signedIn, screen: windowScreen\(pageScreen, windowApi\.mainVisible\)/)
  assert.match(chat, /signedIn: \(\) => snap\.value\?\.signedIn === true, screen: windowScreen\(pageScreen, \(\) => windowApi\.chatVisible\(id\)\)/)
  assert.match(read('pages/list/core-roster.mjs'), /emit\('asn:state', \{[^\n]*signedIn: reloginBar\.signedIn/, '分開的對話視窗拿得到登入狀態')
  assert.match(list, /watch\(\(\) => reloginBar\.signedIn, \(\) => sync\(\)\)/)
  assert.match(list, /useDeskAsk\(\{[^}]*hub: core\.hub/, '合併模式聽得到門鈴')
  assert.match(merged, /say, hub, hands: true,/, '名單那一頁：沒點開的也分紅黃（#3101）')
  assert.match(merged, /say, hub,/)
  assert.match(chat, /say: barRecord, hub: eventHub/, '分開視窗聽得到門鈴')
  for (const [page, html] of [['list', read('pages/list/list.html')], ['chat', read('pages/chat/chat.html')]]) {
    assert.match(html, /<template #msgs-tail><asn-ask-box [^>]*:box="askBox" :body="askBody" @open="openAskTerm">/, `${page} 接上框`)
    assert.ok(html.includes('href="../../parts/ask-box.css"'), `${page} 載入框的樣式`)
  }
})

test('守門：本機兩支指令只在出口寫一次，只有電腦兩頁接', () => {
  const exit = read('lib/core/tauri.mjs')
  assert.equal((exit.match(/invoke\('partner_ask_offer'/g) ?? []).length, 1)
  assert.equal((exit.match(/invoke\('partner_ask_choose'/g) ?? []).length, 1)
  const users = []
  const walk = dir => {
    for (const e of fs.readdirSync(new URL(`../../ui/${dir}`, import.meta.url), { withFileTypes: true })) {
      const p = `${dir}${e.name}`
      if (e.isDirectory()) walk(`${p}/`)
      else if (/\.(mjs|js|html)$/.test(e.name) && /partnerAsk(Offer|Choose)/.test(read(p))) users.push(p)
    }
  }
  walk('')
  assert.deepEqual(users.sort(), ['lib/core/tauri.mjs', 'pages/chat/chat.js', 'pages/list/use-desk-ask.mjs'])
})
