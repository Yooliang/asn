import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { createGripDrag } from '../../ui/lib/device/device-grip.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'

const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const dev = (key, label, extra = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [], ...extra })
const DEVICES = () => [dev('H', '家用機', { self: true }), dev('W', '工作機'), dev('P', '筆電'), dev('G', '舊電腦')]

const mountStack = () => mountComponent(SettingsPanel, { st: { devices: DEVICES(), accounts: {} }, meAv: '', catKey: 'devices', layout: 'stack' })

const placeRows = m => m.findAll('li.m-dv-row[data-dev]').forEach((el, i) => { el.getBoundingClientRect = () => ({ top: i * 100, height: 100 }) })
const reorders = m => m.emitted('act').filter(e => e[0] === 'device-reorder').map(e => e[1])

test('窄版設備頁：按住把手拖到別台上放開，送出排序', async () => {
  const m = mountStack()
  try {
    await settle(m)
    placeRows(m)
    const grips = m.findAll('button.m-dv-grip')
    assert.equal(grips.length, 3, '本機沒有把手')
    await m.trigger(grips[0], 'pointerdown')
    assert.ok(m.find('li.m-dv-row[data-dev="W"]').classList.contains('dragging'))
    await m.trigger(grips[0], 'pointermove', { clientY: 280 })
    assert.ok(m.find('li.m-dv-row[data-dev="P"]').classList.contains('drop-after'))
    await m.trigger(grips[0], 'pointerup')
    assert.deepEqual(reorders(m), [{ drag: 'W', target: 'P', after: true }])
    assert.ok(!m.find('li.m-dv-row.dragging') && !m.find('li.m-dv-row.drop-after'), '放開後清掉拖曳狀態')
  } finally { m.unmount() }
})

test('窄版設備頁：拖到一半被系統取消（pointercancel）只清拖曳狀態、不送排序；之後正常放開照送（#3294）', async () => {
  const m = mountStack()
  try {
    await settle(m)
    placeRows(m)
    const grips = m.findAll('button.m-dv-grip')
    await m.trigger(grips[0], 'pointerdown')
    await m.trigger(grips[0], 'pointermove', { clientY: 280 })
    assert.ok(m.find('li.m-dv-row[data-dev="P"]').classList.contains('drop-after'), '取消前已有落點')
    await m.trigger(grips[0], 'pointercancel')
    assert.deepEqual(reorders(m), [], '取消不送排序')
    assert.ok(!m.find('li.m-dv-row.dragging') && !m.find('li.m-dv-row.drop-after'), '取消後清掉拖曳狀態')
    await m.trigger(grips[0], 'pointerdown')
    await m.trigger(grips[0], 'pointermove', { clientY: 280 })
    await m.trigger(grips[0], 'pointerup')
    assert.deepEqual(reorders(m), [{ drag: 'W', target: 'P', after: true }], '正常放開照送排序')
  } finally { m.unmount() }
})

test('窄版設備頁：沒有移動就放開不送排序', async () => {
  const m = mountStack()
  try {
    await settle(m)
    placeRows(m)
    const grip = m.findAll('button.m-dv-grip')[0]
    await m.trigger(grip, 'pointerdown')
    await m.trigger(grip, 'pointerup')
    await m.trigger(grip, 'pointermove', { clientY: 280 })
    await m.trigger(grip, 'pointercancel')
    assert.deepEqual(reorders(m), [])
    assert.ok(!m.find('li.m-dv-row.dragging'))
  } finally { m.unmount() }
})

test('把手拖曳：不准拖的那一列按下去不會開始，之後移動、放開都不排序', () => {
  const drag = { key: '', over: '', after: false }
  const calls = []
  const grip = createGripDrag({ drag, canStart: key => key !== 'H', reorder: (...a) => calls.push(a) })
  grip.down('H', {})
  grip.move({ clientY: 10 })
  grip.up()
  assert.deepEqual([drag, calls], [{ key: '', over: '', after: false }, []])
})

test('面板的重新登入框跟著面板的版面，手機與面板的把手拖曳是同一份', () => {
  const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
  const panel = read('../../ui/lib/settings/settings-panel.mjs')
  assert.match(panel, /<asn-account-action [^>]*:layout="accountLayout"/)
  for (const src of [panel, read('../../ui/pages/m/use-account-switch.mjs')]) assert.match(src, /createGripDrag\(\{/)
})
