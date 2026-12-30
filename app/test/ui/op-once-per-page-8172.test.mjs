import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createOpRunner, pageFlights } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { ActionBar } from '../../ui/lib/chat/actionbar.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { currentResult, dismissResult } from '../helpers/page-result.mjs'
import { PID, fid } from '../fake-relay.mjs'

const who = name => ({ id: fid('H', name), node: 'H', partnerId: PID('H', name), agent: name, nick: name, status: 'offline', engine: 'claude', device: '設備' })

function page() {
  const w = { sent: [], open: [], tell: [], records: [], dones: [], timers: [], flights: new Map(), barOpen: true }
  const runner = (label, extra = {}) => {
    const state = { runs: {} }
    const r = createOpRunner({
      api: {}, state, flights: w.flights, setTimer: () => { w.timers.push(label); return w.timers.length }, clearTimer: () => {},
      onRecord: e => w.records.push([label, e.text]), onDone: e => w.dones.push([label, e.op]),
      run: (_api, friend, op, _input, { onUpdate }) => {
        w.sent.push([label, friend.agent, op])
        onUpdate({ phase: 'working', done: false, text: `${op}中` })
        w.tell.push(text => onUpdate({ phase: 'working', done: false, text }))
        return new Promise(res => w.open.push(view => { onUpdate(view); res(view) }))
      }, ...extra,
    })
    return { ...r, state, text: f => state.runs[f.id]?.view.text ?? '' }
  }
  w.list = runner('名單')
  w.bar = runner('對話', { failInBar: () => w.barOpen })
  w.runner = runner
  return w
}

test('#8172 名單按過還在做，再從對話按（反過來也是）：只送一次，兩邊都看到原本那次的進度與結果，記錄只有一行', async () => {
  for (const [first, second] of [['list', 'bar'], ['bar', 'list']]) {
    const w = page(), f = who('小文')
    const a = w[first].start(f, 'resume', {})
    w.tell[0]('快好了')
    const b = w[second].start(f, 'resume', {})
    assert.equal(w.sent.length, 1, first)
    assert.equal(w[second].text(f), '快好了', '後按的那邊接著看')
    w.tell[0]('再一下')
    assert.deepEqual([w[first].text(f), w[second].text(f)], ['再一下', '再一下'])
    w.open[0]({ phase: 'done', done: true, text: '已喚醒，視窗開好了。' })
    assert.deepEqual([(await a).text, (await b).text], ['已喚醒，視窗開好了。', '已喚醒，視窗開好了。'])
    assert.deepEqual([w[first].text(f), w[second].text(f)], ['已喚醒，視窗開好了。', '已喚醒，視窗開好了。'])
    assert.equal(w.records.length, 1, '對話裡只留一行')
    assert.deepEqual([...w.timers].sort(), ['名單', '對話'].sort(), '兩邊都會自己收掉')
    assert.deepEqual([...w.dones].sort(), [['名單', 'resume'], ['對話', 'resume']].sort())
  }
})

test('#8172 做完或失敗後，從另一個入口再按照常再送', async () => {
  for (const phase of ['done', 'failed']) {
    const w = page(), f = who('小文')
    const a = w.list.start(f, 'resume', {})
    w.open[0]({ phase, done: true, text: 'x' })
    await a
    w.bar.start(f, 'resume', {})
    assert.deepEqual(w.sent, [['名單', '小文', 'resume'], ['對話', '小文', 'resume']], phase)
  }
  dismissResult()
})

test('#8172 失敗只說一次：對話開著寫在最下面那一條，沒開著才跳提示', async () => {
  for (const [first, second] of [['list', 'bar'], ['bar', 'list']]) for (const open of [true, false]) {
    dismissResult()
    const w = page(), f = who('小文')
    const a = w[first].start(f, 'resume', {})
    w[second].start(f, 'resume', {})
    w.barOpen = open
    w.open[0]({ phase: 'failed', done: true, text: '沒有成功：不行' })
    await a
    assert.equal(w.list.text(f), '')
    assert.equal(w.bar.text(f), open ? '沒有成功：不行' : '')
    assert.equal(currentResult().text, open ? '' : '小文：沒有成功：不行，再按一次就會重試', `${first} ${open}`)
    assert.equal(w.records.length, 1)
  }
  dismissResult()
})

test('#8172 不同的操作、不同的夥伴照舊各送各的；換班進行中另一個入口按關閉視窗送得出去', () => {
  const w = page(), f = who('小文')
  w.bar.start(f, 'handover', {})
  w.list.start(f, 'close', {})
  w.list.start(who('小武'), 'handover', {})
  assert.deepEqual(w.sent.map(x => x.slice(1)), [['小文', 'handover'], ['小文', 'close'], ['小武', 'handover']])
})

test('#8172 一邊收掉那一行，另一邊的進度還在', () => {
  const w = page(), f = who('小文')
  w.list.start(f, 'resume', {})
  w.bar.start(f, 'resume', {})
  w.list.dismiss(f.id)
  w.tell[0]('快好了')
  assert.deepEqual([w.list.text(f), w.bar.text(f)], ['', '快好了'])
})

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const LAUNCHER = { profiles: [{ id: 'claude' }], cwd_allow: ['D:/x'] }
async function openBar(f, sent) {
  const api = {
    authStatus: async () => ({ signed_in: true }), launchers: async () => ({ machines: [{ node: 'H', launcher: LAUNCHER, online: true }] }),
    subagentsQuery: async () => ({}), tasksQuery: async () => ({}),
    partnerOp: async body => { sent.push(body.op); return { id: 'op1' } }, partnerOps: async () => ({ ops: [{ id: 'op1', status: 'claimed' }] }),
  }
  const m = mountComponent(ActionBar, { friend: f, selfNode: 'H', skin: 'line', api, callable: true, opLine: true, active: true })
  await settle(m)
  return m
}
const press = async (m, sent) => {
  await m.trigger(m.find('.mbar-acts [data-slot="line-wake"]'), 'click')
  for (let i = 0; i < 20 && !sent.length; i++) await settle(m)
}

test('#8172 真的掛上功能列：名單先按過就不再送；分頁關掉後才失敗改跳提示，不會什麼都不說', async () => {
  dismissResult()
  const f = who('功能列'), sent = [], listSent = []
  let finish
  const list = createOpRunner({ api: {}, state: { runs: {} }, flights: pageFlights, setTimer: () => 1, clearTimer: () => {}, run: (_a, _f, op, _i, { onUpdate }) => { listSent.push(op); onUpdate({ phase: 'working', done: false, text: '正在處理…' }); return new Promise(r => { finish = r }) } })
  const done = list.start(f, 'resume', {})
  const m = await openBar(f, sent)
  await press(m, sent)
  assert.deepEqual([listSent, sent], [['resume'], []])
  assert.match(JSON.stringify(m.emitted('op-note')), /正在處理…/)
  m.unmount()
  finish({ phase: 'failed', done: true, text: '沒有成功：不行' })
  await done
  assert.equal(currentResult().text, '功能列：沒有成功：不行，再按一次就會重試')
  dismissResult()
})

test('#8172 名單選單與對話功能列記在同一份', () => {
  const read = p => readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  for (const p of ['pages/list/buddy-menu.mjs', 'lib/chat/actionbar.mjs']) assert.match(read(p), /createOpRunner\(\{ api: [\w.]+, state: opRun, selfNode: \(\) => [\w.]+, flights: pageFlights, /, p)
})
