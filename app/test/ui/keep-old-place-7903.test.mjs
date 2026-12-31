import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { fid, PID } from '../fake-relay.mjs'
import { memStore } from '../helpers.mjs'
import { injectSource, tableFor } from '../smoke/smoke-inject.mjs'
import { deskMe, storeWithMe } from '../smoke/smoke-me.mjs'
import { AsnCore, NARROW_VIEW_BASE, VIEW_BASE } from '../../ui/lib/core/core.mjs'

const COUNT = 60, ID = fid('P', 'demo')
const WIDTHS = [520, 1200, 420, 1200, 900, 1200]

function runPage() {
  const start = Date.now() - 3 * 86_400_000
  const log = Array.from({ length: COUNT }, (_, i) => ({ k: i % 3 ? 'them' : 'me', id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, text: `第${i + 1}則${'這是一段會換行的話，'.repeat((i * 7) % 13)}`, t: start + i * 3_600_000 }))
  const friend = { id: ID, node: 'P', agent: 'demo', nick: 'demo', known: true, partnerId: PID('P', 'demo') }
  const table = tableFor({ name: 'old-place', page: 'pages/list/list.html', state: { signedIn: true } })
  table.relay_list = { members: [{ id: 'P', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo', partner_id: friend.partnerId }] }] }
  table.store_load = storeWithMe(table, deskMe({ tabs: [ID] }), { chats: JSON.stringify({ friends: [friend], logs: { [ID]: log } }) })
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../helpers/old-place-page.mjs', import.meta.url)), String(COUNT)], { input: injectSource(table), encoding: 'utf8', timeout: 90_000 })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)
}

const seen = runPage()

test('整頁：一對一 60 則，從第 5、9、13、17、21、23 則開始來回拉寬拉窄，最上面都是同一則', () => {
  assert.deepEqual(Object.keys(seen.reading), ['5', '9', '13', '17', '21', '23'])
  for (const [start, shots] of Object.entries(seen.reading)) {
    assert.equal(shots[0].top, Number(start))
    assert.deepEqual(shots.slice(1).map(s => [s.width, s.top]), WIDTHS.map(w => [w, Number(start)]), `從第 ${start} 則開始`)
  }
})

test('整頁：停在最底的，拉窄拉寬還在最底，窄的時候一開始就只畫最近 40 則', () => {
  assert.deepEqual(seen.bottom.map(s => [s.width, s.gap, s.drawnAtOnce, s.drawn]), [[520, NARROW_VIEW_BASE], [1200, COUNT], [420, NARROW_VIEW_BASE], [1200, COUNT]].map(([w, n]) => [w, 0, n, n]))
})

test('整頁：窄的時候往上看完、回到最底，收回最近 40 則，再拉寬照舊', () => {
  assert.deepEqual([seen.back.narrow.top, seen.back.narrow.drawn], [23, COUNT])
  assert.deepEqual([seen.back.bottom.gap, seen.back.bottom.drawn], [0, NARROW_VIEW_BASE])
  assert.deepEqual([seen.back.wide.gap, seen.back.wide.drawn], [0, COUNT])
})

test('換成較少的則數：只留正在往上看的那一段，別段照舊 40；來了新訊息不掉最舊的；換回來不越疊越多', () => {
  const core = new AsnCore({ transport: {}, store: memStore(), selfNode: 'T', windowName: 'T-ASN', log: () => {} })
  const rows = n => Array.from({ length: n }, (_, i) => ({ k: 'them', id: `m${i}`, text: `第${i}則`, t: 1000 + i }))
  core.logs.set('W/甲', rows(60)); core.logs.set('W/乙', rows(60)); core.logs.set('W/丙', rows(400))
  core.setViewBase(NARROW_VIEW_BASE, 'W/甲')
  assert.deepEqual(['W/甲', 'W/乙'].map(id => core.paneViewOf(id).length), [60, 40])
  core.logs.set('W/甲', rows(61))
  assert.equal(core.paneViewOf('W/甲')[0].text, '第0則')
  core.trimOlder('W/甲')
  assert.equal(core.paneViewOf('W/甲').length, 40)
  core.setViewBase(VIEW_BASE)
  core.olderExtra.set('W/丙', 50)
  for (let i = 0; i < 3; i++) {
    core.setViewBase(NARROW_VIEW_BASE, 'W/丙')
    assert.equal(core.paneViewOf('W/丙').length, VIEW_BASE + 50)
    core.setViewBase(VIEW_BASE, 'W/丙')
    assert.equal(core.paneViewOf('W/丙').length, VIEW_BASE + 50)
  }
  core.trimOlder('W/丙')
  core.setViewBase(NARROW_VIEW_BASE)
  core.olderExtra.set('W/丙', 50)
  core.setViewBase(VIEW_BASE, 'W/丙')
  assert.equal(core.paneViewOf('W/丙').length, VIEW_BASE)
})
