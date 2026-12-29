import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { ROSTER_POLL_MS } from '../../ui/lib/account/account-roster.mjs'
import { needsAccounts } from '../../ui/lib/partner/row-line.mjs'
import { createListPace, createPacedQuery } from '../../ui/lib/core/paced-query.mjs'

const flush = () => new Promise(r => setImmediate(r))

const src = fs.readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const intervalLine = src.split('\n').find(l => l.trim().startsWith('setInterval(() => { void accounts.refreshQuota()'))
const paceLine = src.split('\n').find(l => l.trim().startsWith('const accountsPace = createPacedQuery('))
const accountsBlock = src.slice(src.indexOf('    const accountsPace = createPacedQuery('), src.indexOf("    listPace.onChanged('accounts', accountsAgain)") + "    listPace.onChanged('accounts', accountsAgain)".length)

function boot({ open, visible, rowLine = '', listPace = createListPace(), now = () => 0 }) {
  const shown = []
  const listScreen = { onVisibility: fn => shown.push(fn) }
  const n = { quota: 0, roster: 0 }
  const accounts = { refreshQuota: async () => { n.quota++ }, refreshRoster: async () => { n.roster++ } }
  const listSeen = () => visible.value ?? visible
  const devicesOpen = () => open
  let tick = null
  let every = null
  const setInterval = (f, ms) => { tick = f; every = ms }
  const paced = o => createPacedQuery({ ...o, now })
  new Function('accounts', 'listSeen', 'devicesOpen', 'setInterval', 'ROSTER_POLL_MS', 'needsAccounts', 'dims', 'createPacedQuery', 'listPace', 'listScreen', accountsBlock)(accounts, listSeen, devicesOpen, setInterval, ROSTER_POLL_MS, needsAccounts, { rowLine }, paced, listPace, listScreen)
  return { n, tick, every, show: () => shown.forEach(fn => fn()) }
}

test('設備與帳號頁開著但視窗藏起來：不讀帳號名單', async () => {
  assert.ok(intervalLine, '找得到那一行')
  const h = boot({ open: true, visible: false })
  h.tick()
  await flush()
  assert.equal(h.n.roster, 0)
  assert.equal(h.n.quota, 1, '額度是本機呼叫，照讀')
})

test('設備與帳號頁開著且看得到：照讀帳號名單；頁面沒開不讀', async () => {
  const on = boot({ open: true, visible: true })
  on.tick()
  await flush()
  assert.equal(on.n.roster, 1)
  const off = boot({ open: false, visible: true })
  off.tick()
  await flush()
  assert.equal(off.n.roster, 0)
})

test('#8594 夥伴第二行顯示額度或帳號時，名單看得到就照讀帳號名單；顯示別的或看不到就不讀', async () => {
  for (const [rowLine, visible, n] of [['quota', true, 1], ['account', true, 1], ['quota', false, 0], ['words', true, 0], ['place', true, 0]]) {
    const h = boot({ open: false, visible, rowLine })
    h.tick()
    await flush()
    assert.equal(h.n.roster, n, `${rowLine} ${visible}`)
  }
})

test('間隔用 ROSTER_POLL_MS，不再寫死 5 * 60_000', () => {
  assert.ok(intervalLine.includes('ROSTER_POLL_MS'))
  assert.ok(!intervalLine.includes('5 * 60_000'))
  assert.equal(boot({ open: true, visible: true }).every, ROSTER_POLL_MS)
  assert.match(src, /import \{[^}]*ROSTER_POLL_MS[^}]*\} from '\.\.\/\.\.\/lib\/account\/account-roster\.mjs'/)
})

test('listSeen 把開著的面板視窗也算看得到，且重讀判斷用它', () => {
  const launch = fs.readFileSync(new URL('../../ui/pages/list/launch-state.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(launch, /export const listSeen = \(\) => listScreen\.visible\(\) \|\| sess\.panelWins\.length > 0/)
  assert.match(launch, /const listShown = async \(\) => \{ await listScreen\.refresh\(\); return listSeen\(\) \}/)
  assert.ok(src.includes('const accountsWanted = () => (devicesOpen() || needsAccounts(dims.rowLine)) && listSeen()'))
  assert.ok(intervalLine.includes('if (!accountsWanted()) return'))
  assert.match(src, /listSeen, refreshCliTools/)
})

test('#8594 改成顯示額度或帳號的當下就先讀一次帳號名單，不等下一輪；名單看不到或改成別的不讀', () => {
  const line = src.split('\n').find(l => l.trim().startsWith('watch(() => needsAccounts(dims.rowLine)'))
  assert.ok(line, '找得到那一行')
  for (const [rowLine, visible, n] of [['quota', true, 1], ['account', true, 1], ['quota', false, 0], ['words', true, 0], ['', true, 0]]) {
    let roster = 0
    const watch = (get, run) => run(get())
    new Function('watch', 'needsAccounts', 'dims', 'listSeen', 'accounts', line)(watch, needsAccounts, { rowLine }, () => visible, { refreshRoster: async () => { roster++ } })
    assert.equal(roster, n, `${rowLine} ${visible}`)
  }
})

test('#8823 補漏模式：帳號名單不自己五分鐘讀一次，額度照讀；只放慢名單（list_ms）時照舊五分鐘', async () => {
  for (const [pace, roster] of [[{ mail_ms: 10 * 60_000, for_ms: 3 * 60 * 60_000, resume_ms: 10 * 60_000 }, 1], [{ mail_ms: 10 * 60_000, for_ms: 3 * 60 * 60_000, list_ms: 10 * 60_000 }, 12]]) {
    let t = 0
    const listPace = createListPace({ now: () => t })
    listPace.set(pace)
    const h = boot({ open: true, visible: true, listPace, now: () => t })
    for (let i = 0; i < 12; i++) { h.tick(); await flush(); t += ROSTER_POLL_MS }
    assert.deepEqual(h.n, { quota: 12, roster }, JSON.stringify(pace))
  }
})

test('#8823 補漏說帳號變了、視窗正看不到：記下來，回到看得到時補讀一次，不等兩小時保底', async () => {
  const visible = { value: true }
  const listPace = createListPace()
  const h = boot({ open: true, visible, listPace })
  listPace.set({ mail_ms: 600_000, for_ms: 3 * 3600_000, resume_ms: 600_000 })
  await flush()
  const from = h.n.roster
  visible.value = false
  listPace.set({ changed: ['accounts'] })
  await flush()
  assert.equal(h.n.roster, from, '看不到時不讀')
  visible.value = true
  h.show()
  await flush()
  assert.equal(h.n.roster, from + 1, '回來補一次')
  h.show()
  await flush()
  assert.equal(h.n.roster, from + 1, '補過就不再補')
  visible.value = false
  listPace.set({ changed: ['accounts'] })
  visible.value = true
  h.tick()
  await flush()
  assert.equal(h.n.roster, from + 2, '從面板視窗看得到、沒有回前景事件時，五分鐘那一輪補')
})

test('#8823 只帶待辦的那一則不改節奏，期限到了保底回原本間隔', () => {
  let t = 0
  const pace = createListPace({ now: () => t })
  pace.set({ mail_ms: 600_000, for_ms: 3600_000, resume_ms: 600_000 })
  pace.set({ pending: ['perm_req'] })
  assert.equal(pace.resuming(), true, '只帶待辦不關補漏')
  assert.equal(pace.floor(ROSTER_POLL_MS), 2 * 3600_000)
  t = 3600_000 + 1
  assert.equal(pace.floor(ROSTER_POLL_MS), ROSTER_POLL_MS)
})
