import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createPanelAim, takeAuthWant } from '../../ui/lib/device/auth-jump.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { createNarrowGoto } from '../../ui/lib/roster/narrow-goto.mjs'

const rig = listed => {
  const calls = []
  const goto = createNarrowGoto({
    column: () => '', hasDevice: n => listed.includes(n),
    aim: n => calls.push(['aim', n]), pickWide: n => calls.push(['pick', n]),
    openWide: async (...a) => calls.push(['open', ...a.filter(x => x !== undefined)]),
  })
  return { goto, calls }
}

test('#4577：寬版按「去重新登入」，先指定授權分頁、開設備頁，再選那一台', async () => {
  const t = rig(['nAAA'])
  await t.goto.panel('setting', 'devices', 'nAAA')
  assert.deepEqual(t.calls, [['aim', 'nAAA'], ['open', 'setting', 'devices', 'nAAA'], ['pick', 'nAAA']])
})

test('#4577：那台不在清單上時照舊只開設備清單', async () => {
  const t = rig([])
  await t.goto.panel('setting', 'devices', 'nAAA')
  assert.deepEqual(t.calls, [['open', 'setting', 'devices']])
})

test('#4577：詳情只認自己那一台，認到就消掉指定；授權分頁看不到時不切', () => {
  const want = { wantedDevice: 'nAAA' }
  assert.equal(takeAuthWant(want, 'nBBB', true), false)
  assert.equal(takeAuthWant(want, 'nAAA', true), true)
  assert.equal(takeAuthWant(want, 'nAAA', true), false)
  const hidden = { wantedDevice: 'nAAA' }
  assert.equal(takeAuthWant(hidden, 'nAAA', false), false)
  assert.equal(hidden.wantedDevice, '')
})

test('#4577：分離視窗剛開，打招呼的回覆帶得到要看哪一台，給一次就沒了', () => {
  const aim = createPanelAim()
  aim.keep('setting', 'nAAA')
  aim.keep('guide', undefined)
  assert.equal(aim.take('guide'), undefined)
  assert.equal(aim.take('setting'), 'nAAA')
  assert.equal(aim.take('setting'), undefined)
  aim.keep('setting', 'nAAA')
  aim.keep('setting', undefined)
  assert.equal(aim.take('setting'), undefined)
})

test('#4577：設定視窗的設備清單晚到，清單一到就選到那一台並指定授權分頁', async t => {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
  globalThis.Vue = probe.Vue
  t.after(() => {
    probe.unmount()
    if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
  })
  const { usePanelDevice } = await import('../../ui/pages/panel/use-panel-device.mjs')
  const { authWant } = await import('../../ui/lib/device/auth-jump.mjs')
  const { ref } = probe.Vue
  const devices = ref([])
  const device = usePanelDevice({ kind: 'setting', key: ref('devices'), devices, openChat: () => {}, rel: {}, loadRel: () => {}, api: {}, visibility: { hidden: () => true, watch: () => {} } })
  device.aim('nAAA')
  assert.equal(device.dev, '')
  devices.value = [{ key: 'nAAA' }]
  assert.equal(device.dev, 'nAAA')
  assert.equal(authWant().wantedDevice, 'nAAA')
})

test('#4577：寬版選台、打招呼回覆與詳情都接上', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  assert.match(read('pages/list/chat-open.mjs'), /aim: node => \{ authWant\(\)\.wantedDevice = node \}, pickWide: node => pickWideDevice\(node\)/)
  assert.match(read('pages/list/chat-open.mjs'), /panelAim\.keep\(kind, node\)/)
  assert.match(read('pages/list/list.js'), /emit\('asn:panel', panelHello\(c\.kind\)\)/)
  assert.match(read('pages/list/list.js'), /setWideDevicePick\(node => \{ if \(paneOnly\.value === ''\) wideDev\.value = node \}\)/)
  assert.match(read('pages/panel/panel.js'), /if \(p\.node\) device\.aim\(p\.node\)/)
  assert.match(read('parts/device-detail.mjs'), /takeAuthWant\(want, props\.dev\.key, authShown\.value\)\) pick\('auth'\)/)
})
