import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { ROSTER_POLL_MS } from '../../ui/lib/account/account-roster.mjs'
import { needsAccounts } from '../../ui/lib/partner/row-line.mjs'

const src = fs.readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const intervalLine = src.split('\n').find(l => l.trim().startsWith('setInterval(() => { void accounts.refreshQuota()'))

function boot({ open, visible, rowLine = '' }) {
  const n = { quota: 0, roster: 0 }
  const accounts = { refreshQuota: async () => { n.quota++ }, refreshRoster: async () => { n.roster++ } }
  const listSeen = () => visible
  const devicesOpen = () => open
  let tick = null
  let every = null
  const setInterval = (f, ms) => { tick = f; every = ms }
  new Function('accounts', 'listSeen', 'devicesOpen', 'setInterval', 'ROSTER_POLL_MS', 'needsAccounts', 'dims', intervalLine)(accounts, listSeen, devicesOpen, setInterval, ROSTER_POLL_MS, needsAccounts, { rowLine })
  return { n, tick, every }
}

test('設備與帳號頁開著但視窗藏起來：不讀帳號名單', () => {
  assert.ok(intervalLine, '找得到那一行')
  const h = boot({ open: true, visible: false })
  h.tick()
  assert.equal(h.n.roster, 0)
  assert.equal(h.n.quota, 1, '額度是本機呼叫，照讀')
})

test('設備與帳號頁開著且看得到：照讀帳號名單；頁面沒開不讀', () => {
  const on = boot({ open: true, visible: true })
  on.tick()
  assert.equal(on.n.roster, 1)
  const off = boot({ open: false, visible: true })
  off.tick()
  assert.equal(off.n.roster, 0)
})

test('#8594 夥伴第二行顯示額度或帳號時，名單看得到就照讀帳號名單；顯示別的或看不到就不讀', () => {
  for (const [rowLine, visible, n] of [['quota', true, 1], ['account', true, 1], ['quota', false, 0], ['words', true, 0], ['place', true, 0]]) {
    const h = boot({ open: false, visible, rowLine })
    h.tick()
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
  assert.ok(intervalLine.includes('(devicesOpen() || needsAccounts(dims.rowLine)) && listSeen()'))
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
