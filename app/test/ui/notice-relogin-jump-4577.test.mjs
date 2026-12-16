import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { takeAuthWant } from '../../ui/lib/device/auth-jump.mjs'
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

test('#4577：詳情只認自己那一台、授權分頁看得到時才吃掉指定', () => {
  const want = { target: 'nAAA' }
  assert.equal(takeAuthWant(want, 'nBBB', true), false)
  assert.equal(takeAuthWant(want, 'nAAA', false), false)
  assert.equal(takeAuthWant(want, 'nAAA', true), true)
  assert.equal(takeAuthWant(want, 'nAAA', true), false)
})

test('#4577：寬版選台、獨立視窗與詳情都接上', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  assert.match(read('pages/list/chat-open.mjs'), /aim: node => \{ authWant\(\)\.target = node \}, pickWide: node => pickWideDevice\(node\)/)
  assert.match(read('pages/list/chat-open.mjs'), /emit\('asn:panel', \{ kind, key, node \}\)/)
  assert.match(read('pages/list/list.js'), /setWideDevicePick\(node => \{ if \(paneOnly\.value === ''\) wideDev\.value = node \}\)/)
  assert.match(read('pages/panel/panel.js'), /authWant\(\)\.target = p\.node; device\.dev = p\.node/)
  assert.match(read('parts/device-detail.mjs'), /takeAuthWant\(want, props\.dev\.key, authShown\.value\)\) pick\('auth'\)/)
})
