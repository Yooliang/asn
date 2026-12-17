import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { keepOnlyView, narrowRosterPlan, onlyViewOptions } from '../../ui/lib/roster/narrow-phone-frame.mjs'
import { DEFAULT_DIMS, DEFAULT_SORT_BY, loadDims, pageTabs, rosterAtDefault, rosterPick, rosterResetPicks, shownGroupDim } from '../../ui/lib/roster/dims.mjs'
import { AsnLookPanel, LOOK_RESET, lookItems } from '../../ui/parts/look-panel.mjs'
import { LOOK_CUSTOM } from '../../ui/lib/settings/look-info.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { mountComponent } from '../helpers/render.mjs'

const friends = [
  { id: 'Q/demo', node: 'Q', device: '辦公室', nick: 'demo', status: 'online', engine: 'claude' },
  { id: 'R/阿明', node: 'R', device: '書房電腦', nick: '阿明', status: 'online', engine: 'codex' },
  { id: 'R/小乙', node: 'R', device: '書房電腦', nick: '小乙', status: 'offline', engine: 'claude' },
]
const tabsOf = dim => pageTabs(friends, dim, { selfNode: 'Q', selfName: '辦公室', nodeNames: new Map([['R', '書房電腦']]) }).all
const saved = loadDims({ tabDim: 'status', groupDim: 'status', groupPicked: true, sortBy: 'name' })
const LOOK = { frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color' }
const src = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')

test('#5014 清新外觀把分頁依藏起來，窄版的「只看」也不照分頁依列頁籤；其他外觀照舊', () => {
  assert.deepEqual(onlyViewOptions('device', tabsOf('device'), 'line'), [])
  assert.deepEqual(onlyViewOptions('status', tabsOf('status'), 'line'), [])
  assert.deepEqual(onlyViewOptions('device', tabsOf('device'), 'aero').map(o => o.value), ['', 'Q', 'R'])
  assert.deepEqual(onlyViewOptions('device', tabsOf('device'), 'modern').map(o => o.value), ['', 'Q', 'R'])
})

test('#5014 換成清新外觀時，選著的那頁自動回全部，名單列出所有夥伴', () => {
  const only = keepOnlyView('R', onlyViewOptions('device', tabsOf('device'), 'line'))
  assert.equal(only, '')
  assert.equal(narrowRosterPlan({ narrow: true, skin: 'line', tabDim: 'device', groupDim: 'status', tab: 'Q', only }).tabKey, null)
  assert.equal(narrowRosterPlan({ narrow: true, skin: 'line', tabDim: 'device', groupDim: 'status', tab: '', only: 'Q' }).tabKey, null, '清新外觀就算帶著舊的只看也不篩')
  assert.equal(narrowRosterPlan({ narrow: true, skin: 'modern', tabDim: 'device', groupDim: 'status', tab: '', only: 'Q' }).tabKey, 'Q')
})

test('#5014 清新外觀還原分組依：存檔的分頁依是活躍度時，分組依回預設的活躍度，不被分頁依擠到廠商', () => {
  const keys = ['groupDim', 'sortBy']
  const after = rosterResetPicks(keys).reduce((d, p) => ({ ...d, ...rosterPick(d, p.key, p.value, { skin: 'line' }) }), saved)
  assert.equal(after.groupDim, DEFAULT_DIMS.groupDim)
  assert.equal(after.groupPicked, false)
  assert.equal(after.sortBy, DEFAULT_SORT_BY)
  assert.equal(shownGroupDim({ ...after, skin: 'line' }), DEFAULT_DIMS.groupDim)
  assert.equal(rosterAtDefault(after, keys, { skin: 'line' }), true)
  assert.equal(rosterAtDefault(saved, keys, { skin: 'line' }), false)
  assert.equal(rosterAtDefault({ tabDim: 'status', groupDim: 'engine', groupPicked: false }, keys, { skin: 'line' }), false, '清新外觀畫面上是廠商，按了會變活躍度，不能反灰')
  assert.equal(rosterPick(saved, 'groupDim', '', { skin: 'aero' }).groupDim, 'engine', '其他外觀的分組依照舊避開分頁依')
})

test('#5014 清新外觀已經是預設時，外觀頁的「還原預設」反灰', () => {
  const m = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, LOOK_CUSTOM.desktop), skin: 'line', values: { ...LOOK, tabDim: 'status', groupDim: 'status', groupPicked: false, groupOrder: [] }, layout: 'split' })
  try {
    const b = [...m.findAll('.asn-look-reset button')].find(x => x.textContent.trim() === LOOK_RESET)
    assert.equal(b.disabled, true)
  } finally { m.unmount() }
})

test('#5014 在清新外觀還原後切回玻璃外觀，畫面已經是預設，「還原預設」也要反灰', () => {
  const inLine = rosterResetPicks(['groupDim', 'sortBy']).reduce((d, p) => ({ ...d, ...rosterPick(d, p.key, p.value, { skin: 'line' }) }), loadDims({ tabDim: 'status', groupDim: 'engine', groupPicked: false }))
  assert.deepEqual([inLine.tabDim, inLine.groupDim, inLine.groupPicked], ['status', 'status', false])
  assert.equal(shownGroupDim({ ...inLine, skin: 'aero' }), 'engine')
  assert.equal(rosterAtDefault(inLine, ['groupDim', 'sortBy'], { skin: 'aero' }), true)
})

test('#5014 名單畫面套分組依與「只看」都帶目前外觀', () => {
  assert.match(src('../../ui/pages/list/list.js'), /rosterPick\(dims, op, value, \{ skin: skin\.value \}\)/)
  assert.match(src('../../ui/pages/list/ads-terms.mjs'), /rosterPick\(dims, 'tabDim', v, \{ skin: skin\.value \}\)/)
  assert.match(src('../../ui/pages/list/use-tabs-prefs.mjs'), /onlyViewOptions\(dims\.tabDim, dev\.value\.all, skin\.value\)/)
})
