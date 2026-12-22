import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'

globalThis.Vue = Vue
const { platformOf, setNodePlatforms, isPhoneNode } = await import('../../ui/lib/device/node-platform.mjs')
const { behindSiteLatest, remoteUpdateButton } = await import('../../ui/lib/update/remote-update.mjs')

const LINUX_LATE = { phase: 'ok', entries: [{ version: '0.3.19', platforms: ['官網', 'Play'] }, { version: '0.3.18', platforms: ['官網', 'Linux', 'Play'] }] }
const src = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#3492 平台資料晚到：先以空平台算過的「有新版」與「更新」鈕，登記 linux 之後立刻收掉', () => {
  setNodePlatforms({}, {})
  const behind = Vue.computed(() => behindSiteLatest('0.3.18', LINUX_LATE, platformOf('L')))
  const button = Vue.computed(() => remoteUpdateButton({ mine: { L: null }, node: 'L', version: '0.3.18', releases: LINUX_LATE, platform: platformOf('L') }))
  assert.equal(behind.value, true, '平台還沒到時照官網比')
  assert.equal(button.value?.label, '更新')
  setNodePlatforms({ L: { platform: 'linux' } }, {})
  assert.equal(behind.value, false, '平台到了是 Linux，跟 Linux 已發的 0.3.18 比')
  assert.equal(button.value, null)
  setNodePlatforms({}, {})
  assert.equal(behind.value, true, '平台資料清掉後回到照官網比')
})

test('#3492 手機判斷也跟著平台資料重算', () => {
  setNodePlatforms({}, {})
  const phone = Vue.computed(() => isPhoneNode('P'))
  assert.equal(phone.value, false)
  setNodePlatforms({ P: { platform: 'android' } }, {})
  assert.equal(phone.value, true)
})

test('#3492 名單的「有新版」與「更新」鈕都從 platformOf 拿平台，平台資料由 launch-state 登記', () => {
  const roster = src('pages/list/core-roster.mjs')
  assert.match(roster, /behindLatest = node => behindSiteLatest\(asnBadge\(node\)\?\.version, siteLog\(\), platformOf\(node\), updateFeed\.value\)/)
  assert.match(roster, /remoteBtn = node => remoteUpdateButton\(\{[^\n]*platform: platformOf\(node\)/)
  assert.match(src('pages/list/launch-state.mjs'), /watch\(remoteMachines, m => setNodePlatforms\(m,/)
})
